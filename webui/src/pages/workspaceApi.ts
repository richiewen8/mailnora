// SPDX-License-Identifier: AGPL-3.0-only
import { apiFetch, apiFetchJson } from '@/services/api';
import { jmapCall, jmapRequest, methodResult } from '@/services/jmap/client';

type Addr = { name?: string; email: string };
export type Part = { cid?: string; disposition?: string; blobId: string; name?: string; type: string; size?: number };
export type Item = {
  id: string;
  name?: string | { full?: string };
  email?: string;
  role?: string;
  totalEmails?: number;
  unreadEmails?: number;
  from?: Addr[];
  to?: Addr[];
  cc?: Addr[];
  bcc?: Addr[];
  replyTo?: Addr[];
  messageId?: string[];
  inReplyTo?: string[];
  references?: string[];
  textSignature?: string;
  htmlSignature?: string;
  duration?: string;
  organizerCalendarAddress?: string;
  status?: string;
  isOrigin?: boolean;
  description?: string;
  recurrenceId?: string;
  baseEventId?: string;
  recurrenceRule?: { frequency: string };
  participants?: Record<
    string,
    { email?: string; calendarAddress?: string; participationStatus?: string; roles?: Record<string, boolean> }
  >;
  subject?: string;
  preview?: string;
  receivedAt?: string;
  keywords?: Record<string, boolean>;
  textBody?: { partId: string }[];
  htmlBody?: { partId: string }[];
  bodyValues?: Record<string, { value: string }>;
  attachments?: Part[];
  hasAttachment?: boolean;
  title?: string;
  start?: string;
  timeZone?: string;
  emails?: Record<string, { address: string }>;
  isDefault?: boolean;
  myRights?: { mayAddItems?: boolean };
};
type Change = {
  created?: Record<string, { id: string }>;
  updated?: Record<string, unknown>;
  notCreated?: Record<string, { type: string }>;
  notUpdated?: Record<string, { type: string }>;
};
export function mailbox(accountId: string) {
  const call = <T>(method: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    jmapCall<T>(method, { accountId, ...args }, signal);
  async function get(type: string, ids?: string[], args: Record<string, unknown> = {}, signal?: AbortSignal) {
    if (ids?.length === 0) return [];
    return (await call<{ list: Item[] }>(type + '/get', { ids, ...args }, signal)).list;
  }
  async function change(
    type: string,
    record: Record<string, unknown>,
    id?: string,
    args: Record<string, unknown> = {},
  ) {
    const r = await call<Change>(type + '/set', {
      ...(id ? { update: { [id]: record } } : { create: { item: record } }),
      ...args,
    });
    const result = id ? (Object.hasOwn(r.updated ?? {}, id) ? id : null) : r.created?.item?.id;
    if (!result) throw Error((id ? r.notUpdated?.[id] : r.notCreated?.item)?.type ?? 'changeFailed');
    return result;
  }
  async function query(type: string, filter: Record<string, unknown>, position: number, signal: AbortSignal) {
    const sort =
      type === 'Email'
        ? [{ property: 'receivedAt', isAscending: false }]
        : type === 'CalendarEvent'
          ? [{ property: 'start', isAscending: true }]
          : undefined;

    const properties =
      type === 'Email'
        ? ['id', 'subject', 'from', 'to', 'receivedAt', 'keywords', 'preview', 'hasAttachment']
        : type === 'CalendarEvent'
          ? [
              'id',
              'baseEventId',
              'title',
              'description',
              'start',
              'duration',
              'timeZone',
              'recurrenceId',
              'recurrenceRule',
              'participants',
              'organizerCalendarAddress',
              'isOrigin',
              'status',
            ]
          : undefined;
    const responses = await jmapRequest(
      [
        [
          type + '/query',
          {
            accountId,
            filter,
            sort,
            ...(type === 'CalendarEvent' ? { expandRecurrences: true } : {}),
            position,
            limit: 30,
          },
          'q',
        ],
        [type + '/get', { accountId, properties, '#ids': { resultOf: 'q', name: type + '/query', path: '/ids' } }, 'g'],
      ],
      signal,
    );
    const data = methodResult<{ ids: string[] }>(responses, 'q', type + '/query');
    const rows = methodResult<{ list: Item[] }>(responses, 'g', type + '/get').list;
    const byId = new Map(rows.map((r) => [r.id, r]));
    return data.ids.flatMap((id) => byId.get(id) ?? []);
  }
  async function read(id: string, signal: AbortSignal) {
    const [item] = await get(
      'Email',
      [id],
      {
        properties: [
          'id',
          'from',
          'to',
          'cc',
          'bcc',
          'replyTo',
          'messageId',
          'inReplyTo',
          'references',
          'subject',
          'receivedAt',
          'keywords',
          'textBody',
          'htmlBody',
          'attachments',
          'bodyValues',
        ],
        fetchAllBodyValues: false,
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
      },
      signal,
    );
    if (!item) throw Error('notFound');
    // Only resolve the locally attached PNG referenced by this message.
    const logo = item.attachments?.find(
      (a) =>
        a.cid?.match(/^mn-logo-[a-f0-9-]+@mailnora$/i) &&
        a.type === 'image/png' &&
        a.disposition === 'inline' &&
        a.size &&
        a.size <= 72000,
    );
    if (logo && item.htmlBody?.some((p) => item.bodyValues?.[p.partId]?.value.includes('cid:' + logo.cid))) {
      try {
        const response = await apiFetch(
          '/jmap/download/' +
            [accountId, logo.blobId, 'logo.png'].map(encodeURIComponent).join('/') +
            '?accept=application%2Foctet-stream',
          { signal },
        );
        const bytes = new Uint8Array(await response.arrayBuffer());
        const data = pngData(bytes);
        if (data) {
          for (const p of item.htmlBody) {
            const part = item.bodyValues?.[p.partId];
            if (part) part.value = part.value.replace('cid:' + logo.cid, data);
          }
          item.attachments = item.attachments?.filter((a) => a !== logo);
        }
      } catch {
        if (signal.aborted) throw signal.reason;
      }
    }
    return item;
  }
  async function upload(file: File): Promise<Part> {
    const type = file.type || 'application/octet-stream';
    const { blobId } = await apiFetchJson<{ blobId: string }>('/jmap/upload/' + encodeURIComponent(accountId) + '/', {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': type },
    });
    return { blobId, name: file.name, type, size: file.size };
  }
  async function original(id: string, signal: AbortSignal) {
    const { list } = await call<{ list: { id: string; blobId: string }[] }>(
      'Email/get',
      { ids: [id], properties: ['id', 'blobId'] },
      signal,
    );
    const message = list.find((item) => item.id === id);
    if (
      !message?.blobId ||
      [accountId, message.blobId].some((segment) => !segment || segment === '.' || segment === '..')
    )
      throw Error('Message unavailable');
    return apiFetch(
      '/jmap/download/' +
        [accountId, message.blobId, 'message.eml'].map(encodeURIComponent).join('/') +
        '?accept=application%2Foctet-stream',
      { signal, cache: 'no-store' },
    );
  }
  async function download(part: Part) {
    const name = part.name || 'attachment';
    const res = await apiFetch(
      '/jmap/download/' +
        [accountId, part.blobId, name].map(encodeURIComponent).join('/') +
        '?accept=application%2Foctet-stream',
    );
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await res.blob());
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  async function removeDraft(id: string, folder: string) {
    const { list, state } = await call<{
      list: { keywords: Record<string, boolean>; mailboxIds: Record<string, boolean> }[];
      state: string;
    }>('Email/get', { ids: [id], properties: ['keywords', 'mailboxIds'] });
    const old = list[0];
    if (!old?.keywords?.$draft || !old.mailboxIds[folder] || Object.keys(old.mailboxIds).length !== 1) return;
    const result = await call<{ destroyed?: string[] }>('Email/set', { ifInState: state, destroy: [id] });
    if (!result.destroyed?.includes(id)) throw Error('cleanup');
  }
  async function cancelOccurrence(item: Item) {
    if (!item.baseEventId || item.baseEventId === item.id) throw Error('invalidOccurrence');
    const result = await call<{ destroyed?: string[] }>('CalendarEvent/set', {
      destroy: [item.id],
      sendSchedulingMessages: true,
    });
    if (!result.destroyed?.includes(item.id)) throw Error('cancelFailed');
  }
  return { cancelOccurrence, removeDraft, get, query, change, read, original, upload, download };
}

export function plainText(row: Item) {
  const body =
    (row.textBody?.length ? row.textBody : row.htmlBody)
      ?.map((p) => row.bodyValues?.[p.partId]?.value ?? '')
      .join('\n') ?? '';
  if (row.textBody?.length) return body;
  // Inert template: never mount untrusted mail or load remote tracking images.
  const template = document.createElement('template');
  template.innerHTML = body;
  template.content.querySelectorAll('script,style,head,iframe,object').forEach((el) => el.remove());
  template.content.querySelectorAll('br,p,div,tr,li').forEach((el) => el.after('\n'));
  return template.content.textContent ?? '';
}

export const addresses = (s: string) =>
  s
    .split(/[,;，；]/)
    .map((a) => a.trim())
    .filter(Boolean);
export const valid = (a: string) => /^[^@\s<>]+@[^@\s<>]+$/.test(a);
export const join = (a?: Item['to']) =>
  a
    ?.map((x) => x.email)
    .filter(Boolean)
    .join(', ') || '';
export function escaped(text: string) {
  const el = document.createElement('div');
  el.textContent = text;
  return el.innerHTML.replace(/\r?\n/g, '<br>');
}
export function pngData(bytes: Uint8Array) {
  if (bytes.length < 24 || bytes.length > 72000 || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n))
    return '';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint32(16) > 320 || view.getUint32(20) > 120) return '';
  return 'data:image/png;base64,' + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
}
export function signatureHtml(identity?: Item) {
  return clean(identity?.htmlSignature || '') || escaped(identity?.textSignature || '');
}
// Rebuild formatting and one bounded PNG. Never copy external references or arbitrary attributes.
export function clean(html: string) {
  let hasLogo = false;
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('script,style,iframe,object,svg,math,template').forEach((x) => x.remove());
  const copy = (root: Node): string =>
    Array.from(root.childNodes, (node) => {
      if (node.nodeType === 3) return escaped(node.textContent || '');
      if (!(node instanceof Element)) return '';
      const tag = node.localName;
      if (tag === 'img' && !hasLogo) {
        const src = node.getAttribute('src') || '';
        if (/^data:image\/png;base64,[a-zA-Z0-9+/]{1,96000}={0,2}$/.test(src)) {
          try {
            const data = pngData(Uint8Array.from(atob(src.split(',')[1]), (c) => c.charCodeAt(0)));
            if (data) {
              hasLogo = true;
              return '<img src="' + data + '" alt="Logo">';
            }
          } catch {
            return '';
          }
        }
        return '';
      }
      if (tag === 'br') return '<br>';
      const body = copy(node);
      return /^(p|div|b|strong|i|em|u|s|strike|ul|ol|li|blockquote|h[1-4]|pre)$/.test(tag)
        ? '<' + tag + '>' + body + '</' + tag + '>'
        : body;
    }).join('');
  return copy(template.content);
}

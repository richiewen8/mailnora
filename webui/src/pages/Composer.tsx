// SPDX-License-Identifier: AGPL-3.0-only
import { useEffectEvent, useEffect, useRef, useState } from 'react';
import {
  addresses,
  valid,
  signatureHtml,
  clean,
  escaped,
  join,
  mailbox,
  plainText,
  type Item,
  type Part,
} from './workspaceApi';

export type Tr = (zh: string, en: string) => string;
export type Compose = { kind: 'new' | 'edit' | 'reply' | 'all' | 'forward'; row?: Item; to?: string };
function prepare({ kind, row: r, to }: Compose, ids: Item[], tr: Tr) {
  const draft = {
    to: to || '',
    cc: '',
    bcc: '',
    subject: '',
    html: '',
    parts: [] as Part[],
    files: [] as File[],
    thread: {} as Record<string, string[]>,
  };
  const signature = signatureHtml(ids[0]);
  if (signature) draft.html = '<div><br></div><div>-- <br>' + signature + '</div>';
  if (!r) return draft;
  if (kind === 'edit') {
    const html = r.htmlBody?.map((p) => r.bodyValues?.[p.partId]?.value).join('');
    return {
      ...draft,
      to: join(r.to),
      cc: join(r.cc),
      bcc: join(r.bcc),
      subject: r.subject || '',
      html: html ? clean(html) : escaped(plainText(r)),
      parts: r.attachments || [],
      thread: {
        ...(r.references?.length ? { references: r.references } : {}),
        ...(r.inReplyTo?.length ? { inReplyTo: r.inReplyTo } : {}),
      },
    };
  }
  const forward = kind === 'forward';
  draft.subject = (forward ? 'Fwd: ' : /^re:/i.test(r.subject || '') ? '' : 'Re: ') + (r.subject || '');
  if (forward) draft.parts = r.attachments || [];
  else {
    const seen = new Set(ids.map((i) => i.email?.toLowerCase()));
    const unique = (a: Item['to']) =>
      addresses(join(a))
        .filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()))
        .join(', ');
    draft.to = unique(r.replyTo?.length ? r.replyTo : r.from) || unique(r.to);
    if (kind === 'all') draft.cc = unique([...(r.to || []), ...(r.cc || [])]);
    if (r.messageId?.length)
      draft.thread = { inReplyTo: r.messageId, references: [...(r.references || []), ...r.messageId] };
  }
  draft.html =
    (draft.html || '<div><br></div>') +
    '<blockquote>' +
    escaped([tr('发件人', 'From') + ' ' + join(r.from), r.receivedAt, r.subject, plainText(r)].join('\n')) +
    '</blockquote>';
  return draft;
}
type Data = ReturnType<typeof prepare>;
type Props = {
  initial: Compose;
  companyHtml: string;
  api: ReturnType<typeof mailbox>;
  identities: Item[];
  drafts: string;
  sent?: string;
  tr: Tr;
  finish: (action: string) => void;
  refresh: () => void;
};
export function Composer({ companyHtml, initial, api, identities, drafts, sent, tr, finish, refresh }: Props) {
  const [data, set] = useState(() =>
    prepare(
      initial,
      companyHtml ? [{ ...identities[0], htmlSignature: companyHtml }, ...identities.slice(1)] : identities,
      tr,
    ),
  );
  const editor = useRef<HTMLDivElement>(null);
  const identity = identities[0];
  const saved = useRef<Data | null>(initial.kind === 'edit' ? data : null);
  const currentId = useRef(initial.kind === 'edit' ? initial.row!.id : '');
  const active = useRef<Promise<void> | null>(null);
  const uploads = useRef(new Map<File, Part>());
  const logoUpload = useRef<{ src: string; blobId: string } | null>(null);
  const [busy, lock] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, report] = useState('');
  const [savedData, mark] = useState<Data | null>(initial.kind === 'edit' ? data : null);
  const [initialData] = useState(data);
  const dirty = data !== (savedData ?? initialData);
  const [original] = useState(data.html);
  useEffect(() => {
    editor.current!.innerHTML = original;
  }, [original]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  async function persist(snapshot: Data) {
    if (saved.current === snapshot) return;
    if (!identity?.email || !drafts) throw Error('identity');
    const seen = new Set<string>();
    const recipients = (s: string) =>
      addresses(s)
        .filter((a) => !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()))
        .map((email) => ({ email }));
    const parts = [...snapshot.parts];
    for (const f of snapshot.files) {
      if (!uploads.current.has(f)) uploads.current.set(f, await api.upload(f));
      parts.push(uploads.current.get(f)!);
    }
    const template = document.createElement('template');
    template.innerHTML = clean(snapshot.html);
    const img = template.content.querySelector('img');
    const attachments = parts.map(({ blobId, type, name }) => ({ blobId, type, name, disposition: 'attachment' }));
    let inline: Part | undefined;
    if (img) {
      const bytes = Uint8Array.from(atob(img.getAttribute('src')!.split(',')[1]), (c) => c.charCodeAt(0));
      const src = img.getAttribute('src')!;
      if (logoUpload.current?.src !== src) {
        const { blobId } = await api.upload(new File([bytes], 'logo.png', { type: 'image/png' }));
        logoUpload.current = { src, blobId };
      }
      const { blobId } = logoUpload.current;
      const cid = 'mn-logo-' + crypto.randomUUID() + '@mailnora';
      inline = { blobId, type: 'image/png', cid, disposition: 'inline', name: 'logo.png' };
      img.setAttribute('src', 'cid:' + cid);
    }
    const html = template.innerHTML;
    const text = plainText({ id: '', htmlBody: [{ partId: '2' }], bodyValues: { '2': { value: html } } });
    const id = await api.change('Email', {
      mailboxIds: { [drafts]: true },
      keywords: { $draft: true, $seen: true },
      from: [{ email: identity.email, name: typeof identity.name === 'string' ? identity.name : identity.name?.full }],
      to: recipients(snapshot.to),
      cc: recipients(snapshot.cc),
      bcc: recipients(snapshot.bcc),
      subject: snapshot.subject,
      ...snapshot.thread,
      textBody: [{ partId: '1', type: 'text/plain' }],
      htmlBody: [{ partId: '2', type: 'text/html' }],
      bodyValues: { '1': { value: text }, '2': { value: html } },
      attachments: inline ? [...attachments, inline] : attachments,
    });
    const prior = currentId.current;
    currentId.current = id;
    saved.current = snapshot;
    mark(snapshot);
    if (prior)
      await api
        .removeDraft(prior, drafts)
        .catch(() => report(tr('新版已保存，旧草稿可能仍保留', 'Saved. A previous draft may remain.')));
  }
  const invalid = [data.to, data.cc, data.bcc].flatMap(addresses).some((a) => !valid(a));
  const failure = tr(
    '草稿未保存，请检查网络、附件及容量后重试。',
    'Draft not saved. Check connection, attachments and quota.',
  );
  const autoSave = useEffectEvent(() => persist(data));
  useEffect(() => {
    if (
      !dirty ||
      busy ||
      saving ||
      invalid ||
      error ||
      !(
        savedData ||
        data.to ||
        data.cc ||
        data.bcc ||
        data.subject ||
        data.files.length ||
        data.parts.length ||
        data.html !== original
      )
    )
      return;
    const timer = setTimeout(() => {
      setSaving(true);
      active.current = autoSave()
        .catch(() => report(failure))
        .finally(() => {
          active.current = null;
          setSaving(false);
        });
    }, 2500);
    return () => clearTimeout(timer);
  }, [data, busy, saving, dirty, invalid, error, failure, original, savedData]);
  async function submit(send: boolean) {
    if (busy) return;
    if (invalid || (send && (!sent || ![data.to, data.cc, data.bcc].flatMap(addresses).length)))
      return report(tr('请检查收件地址和发件文件夹', 'Check recipients and Sent folder'));
    lock(true);
    report('');
    try {
      await active.current;
      await persist(data);
      if (!send) return finish('drafts');
      try {
        await api.change('EmailSubmission', { identityId: identity.id, emailId: currentId.current }, undefined, {
          onSuccessUpdateEmail: { '#item': { mailboxIds: { [sent!]: true }, 'keywords/$draft': null } },
        });
        finish('sent');
      } catch {
        finish('unknown');
      }
    } catch {
      report(failure);
      lock(false);
    }
  }
  function update(patch: Partial<Data>) {
    report('');
    set({ ...data, ...patch });
  }
  const tools = [
    ['bold', tr('加粗', 'Bold')],
    ['italic', tr('斜体', 'Italic')],
    ['underline', tr('下划线', 'Underline')],
    ['insertUnorderedList', tr('项目符号', 'Bullets')],
    ['insertOrderedList', tr('编号', 'Numbering')],
    ['removeFormat', tr('清除格式', 'Clear formatting')],
  ];

  return (
    <div className="mn-overlay">
      <form
        className="mn-editor"
        role="dialog"
        aria-modal="true"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(true);
        }}
      >
        <div className="mn-tools">
          <h2>{tr('写邮件', 'Compose')}</h2>
          {companyHtml && <small>{tr('已使用企业签名', 'Company signature applied')}</small>}
          <small role="status">
            {saving
              ? tr('正在保存…', 'Saving…')
              : dirty
                ? tr('尚未保存', 'Unsaved')
                : savedData
                  ? tr('已保存至草稿箱', 'Saved to Drafts')
                  : ''}
          </small>
          <button
            type="button"
            data-close
            disabled={busy || saving}
            onClick={() => {
              if (
                !dirty ||
                confirm(
                  tr('放弃尚未保存的修改？已保存的草稿会保留。', 'Discard unsaved changes? Saved drafts will remain.'),
                )
              ) {
                if (saved.current && saved.current !== initialData) refresh();
                finish('');
              }
            }}
          >
            {tr('关闭', 'Close')}
          </button>
        </div>
        {error && (
          <p className="mn-error" role="alert">
            {error}
          </p>
        )}
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          {(['to', 'cc', 'bcc', 'subject'] as const).map((key, i) => {
            const label = [tr('收件人', 'To'), tr('抄送', 'Cc'), tr('密送', 'Bcc'), tr('主题', 'Subject')][i];
            return (
              <label key={key} className="mn-field">
                {label}
                <input
                  name={key}
                  autoFocus={!i}
                  value={data[key]}
                  placeholder={i === 0 ? tr('多个地址用逗号分隔', 'Separate addresses with commas') : undefined}
                  onChange={(e) => update({ [key]: e.target.value })}
                />
              </label>
            );
          })}
          <div className="mn-tools">
            {tools.map(([cmd, title]) => (
              <button
                type="button"
                key={cmd}
                data-format={cmd}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.current!.focus();
                  document.execCommand(cmd);
                }}
              >
                {title}
              </button>
            ))}
          </div>
          <div
            ref={editor}
            className="mn-rich"
            role="textbox"
            aria-label={tr('正文', 'Message')}
            aria-multiline
            contentEditable={!busy}
            onInput={(e) => update({ html: e.currentTarget.innerHTML })}
            onDrop={(e) => e.preventDefault()}
            onPaste={(e) => {
              e.preventDefault();
              document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
            }}
          />
          {[...data.parts, ...data.files].map((part, i) => (
            <button
              type="button"
              key={i}
              onClick={() =>
                update(
                  i < data.parts.length
                    ? { parts: data.parts.filter((_, n) => i !== n) }
                    : { files: data.files.filter((_, n) => i !== n + data.parts.length) },
                )
              }
            >
              {part.name} ×
            </button>
          ))}
          <input
            type="file"
            multiple
            onChange={(e) => {
              update({ files: [...data.files, ...Array.from(e.target.files || [])] });
              e.target.value = '';
            }}
          />
          <div className="mn-tools">
            <button className="mn-primary" data-send>
              {tr('发送', 'Send')}
            </button>
            <button type="button" data-save onClick={() => void submit(false)}>
              {tr('保存草稿', 'Save draft')}
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

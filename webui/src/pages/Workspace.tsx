// SPDX-License-Identifier: AGPL-3.0-only
import { MessageDetails } from './MessageDetails';
import './messageDetails.css';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  CalendarDays,
  Contact,
  FilePenLine,
  Inbox,
  LogOut,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  Trash2,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSessionInit } from '@/data/session';
import { useAuthStore } from '@/stores/authStore';
import { toggleLanguage } from '@/i18n';
import { JmapMethodError } from '@/services/errors';
import { errorMessage } from '@/lib/jmapErrors';
import { clean, escaped, addresses, valid, mailbox, plainText, type Item } from './workspaceApi';
import { Meeting } from './Meeting';
import { SignatureEditor } from './SignatureEditor';
import { renderSignature, signatureApi, type Company } from './company';
import './workspace.css';

import { Composer, type Compose } from './Composer';
const date = (s?: string) =>
  s ? new Date(s).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' }) : '';
const nameOf = (row: Item) => (typeof row.name === 'string' ? row.name : row.name?.full);
const address = (row: Item) => row.email ?? Object.values(row.emails ?? {})[0]?.address;
function leave() {
  useAuthStore.getState().logout();
  window.location.replace('/account/login');
}
export default function Workspace() {
  const init = useSessionInit();
  const account = useAuthStore((s) => s.primaryAccountId);
  const { t } = useTranslation();
  if (!account || init.isError)
    return (
      <main className="p-10">
        {init.isError ? errorMessage(init.error) : t('common.loading')}
        <button onClick={leave} className="ml-4">
          {t('logout')}
        </button>
      </main>
    );
  return <Desk key={account} account={account} />;
}
function Desk({ account }: { account: string }) {
  const api = useMemo(() => mailbox(account), [account]);
  const cache = useQueryClient();
  const { i18n } = useTranslation();
  const zh = i18n.language === 'zh';
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const [tab, setTab] = useState('inbox');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<Compose | null>(null);
  const [signature, sign] = useState(false);
  const [repeat, frequency] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState(() => {
    const n = new Date();
    return new Date(+n - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  const prefix = ['desk', account];
  const folders = useQuery({
    queryKey: [...prefix, 'folders'],
    queryFn: ({ signal }) => api.get('Mailbox', undefined, {}, signal),
  });
  const identities = useQuery({
    queryKey: [...prefix, 'identity'],
    queryFn: ({ signal }) => api.get('Identity', undefined, {}, signal),
  });
  const identity = identities.data?.[0];
  const [companyHtml, setCompanyHtml] = useState('');
  async function compose(next: Compose) {
    if (next.kind === 'edit') {
      setCompanyHtml('');
      setDraft(next);
      return;
    }
    await execute(async () => {
      const config = await signatureApi<Company & { enabled: boolean }>('mine');
      setCompanyHtml(config.enabled ? renderSignature(config) : '');
      setDraft(next);
    });
  }
  const folder = (role: string) => folders.data?.find((f) => f.role === role);
  const calendar = tab === 'calendar';
  const contacts = tab === 'contacts' || tab === 'directory';
  const mail = !calendar && !contacts;
  const type = calendar
    ? 'CalendarEvent'
    : tab === 'contacts'
      ? 'ContactCard'
      : tab === 'directory'
        ? 'Principal'
        : 'Email';
  const box = folder(tab);
  const list = useQuery({
    queryKey: [...prefix, type, tab, q, offset, calendar ? day : '', box?.id],
    enabled: (!mail || !!box) && (!calendar || !!day) && (tab !== 'directory' || !!q),
    refetchInterval: mail ? 60000 : false,
    queryFn: ({ signal }) => {
      const filter: Record<string, unknown> = {};
      if (q) filter.text = q;
      if (mail) filter.inMailbox = box?.id;
      if (calendar) {
        const from = new Date(day + 'T00:00:00'),
          to = new Date(from);
        to.setDate(to.getDate() + 1);
        filter.after = from.toISOString().split('.')[0] + 'Z';
        filter.before = to.toISOString().split('.')[0] + 'Z';
      }
      return api.query(type, filter, offset, signal);
    },
  });
  const detail = useQuery({
    queryKey: [...prefix, 'read', message],
    enabled: !!message,
    queryFn: ({ signal }) => api.read(message, signal),
  });
  const row = detail.data;
  const refresh = () =>
    cache.invalidateQueries({
      queryKey: prefix,
      predicate: ({ queryKey }) => queryKey[2] === type || (mail && queryKey[2] === 'folders'),
    });
  function show(text: string, error = false) {
    setNotice(text);
    setFailed(error);
  }
  function go(next: string) {
    setTab(next);
    setMessage('');
    setOffset(0);
    setQ('');
    show('');
  }
  async function execute(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    show('');
    try {
      await run();
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      show(
        code === 'forbidden'
          ? tr('没有此操作权限', 'Permission denied')
          : code === 'overQuota'
            ? tr('已超出存储配额', 'Storage quota exceeded')
            : tr('操作未完成，请检查权限和网络后刷新。', 'Operation failed. Check access and network, then refresh.'),
        true,
      );
    } finally {
      setBusy(false);
    }
  }
  async function open(item: Item) {
    setMessage(item.id);
    if (!item.keywords?.$seen)
      await execute(async () => {
        await api.change('Email', { 'keywords/$seen': true }, item.id);
        cache.setQueryData<Item[]>([...prefix, type, tab, q, offset, '', box?.id], (items) =>
          items?.map((x) => (x.id === item.id ? { ...x, keywords: { ...x.keywords, $seen: true } } : x)),
        );
        await cache.invalidateQueries({ queryKey: [...prefix, 'folders'] });
      });
  }
  async function create(form: HTMLFormElement) {
    const values = new FormData(form);
    const value = (n: string) => String(values.get(n) ?? '').trim();
    await execute(async () => {
      const books = await api.get(calendar ? 'Calendar' : 'AddressBook');
      const writable = books.filter((b) => b.myRights?.mayAddItems !== false);
      const book = writable.find((b) => b.isDefault) ?? writable[0];
      if (!book)
        return show(
          tr('请先在账号设置中创建日历或通讯录', 'Create a calendar or address book in settings first'),
          true,
        );
      if (calendar) {
        const guests = [...new Set(addresses(value('guests')).map((a) => a.toLowerCase()))];
        if (guests.some((a) => identities.data?.some((i) => i.email?.toLowerCase() === a)))
          return show(tr('无需邀请自己', 'Remove your own address'), true);
        const participants: Record<string, unknown> = {};
        if (guests.length) {
          if (!identity?.email || guests.some((x) => !valid(x)))
            return show(tr('请核对参会邮箱地址', 'Check attendee addresses'), true);
          participants.owner = {
            '@type': 'Participant',
            email: identity.email,
            calendarAddress: 'mailto:' + identity.email,
            roles: { owner: true, attendee: true },
            participationStatus: 'accepted',
          };
          guests.forEach(
            (email, i) =>
              (participants['p' + i] = {
                '@type': 'Participant',
                email,
                calendarAddress: 'mailto:' + email,
                roles: { attendee: true },
                expectReply: true,
              }),
          );
        }
        await api.change(
          'CalendarEvent',
          {
            '@type': 'Event',
            calendarIds: { [book.id]: true },
            title: value('title'),
            start: day + 'T' + value('time') + ':00',
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            description: value('description'),
            ...(repeat
              ? {
                  recurrenceRule: {
                    '@type': 'RecurrenceRule',
                    frequency: repeat,
                    interval: Number(value('interval')),
                    count: Number(value('count')),
                  },
                }
              : {}),
            duration: 'PT' + value('duration') + 'M',
            ...(guests.length ? { participants, organizerCalendarAddress: 'mailto:' + identity?.email } : {}),
          },
          undefined,
          { sendSchedulingMessages: !!guests.length },
        );
      } else {
        await api.change('ContactCard', {
          '@type': 'Card',
          addressBookIds: { [book.id]: true },
          name: { '@type': 'Name', full: value('title') },
          emails: { work: { '@type': 'EmailAddress', address: value('email') } },
        });
      }
      form.reset();
      frequency('');
      show(
        calendar && value('guests')
          ? tr('会议已保存，已请求发送邀请', 'Meeting saved. Invitations requested.')
          : tr('已保存', 'Saved'),
      );
      setQ('');
      setOffset(0);
      await refresh();
    });
  }
  const nav = [
    ['inbox', tr('收件箱', 'Inbox'), Inbox],
    ['sent', tr('已发送', 'Sent'), Send],
    ['drafts', tr('草稿箱', 'Drafts'), FilePenLine],
    ['archive', tr('归档', 'Archive'), Archive],
    ['junk', tr('垃圾邮件', 'Junk'), Mail],
    ['trash', tr('已删除', 'Trash'), Trash2],
    ['calendar', tr('日历', 'Calendar'), CalendarDays],
    ['contacts', tr('个人通讯录', 'Contacts'), Contact],
    ['directory', tr('企业通讯录', 'Directory'), Users],
  ] as const;
  const issue = folders.error || list.error || detail.error || identities.error;
  const topic = nav.find(([key]) => key === tab)?.[1];
  const noSubject = tr('（无主题）', '(no subject)');
  const directoryDenied =
    tab === 'directory' && list.error instanceof JmapMethodError && list.error.type === 'forbidden';
  const feedback =
    notice || issue ? (
      <p role="status" className={failed || (!notice && issue) ? 'mn-error' : 'mn-note'}>
        {notice ||
          (directoryDenied
            ? tr(
                '目录查询未获授权，请联系邮件管理员检查共享设置。',
                'Directory lookup is not permitted. Contact your mail administrator.',
              )
            : errorMessage(issue))}
      </p>
    ) : null;
  return (
    <div className="mn-desk">
      <header inert={!!draft || signature}>
        <strong>
          <Mail /> Mailnora
        </strong>
        <span>{identity?.email}</span>
        <button data-signature disabled={!identity} onClick={() => sign(true)}>
          {tr('邮件签名', 'Signature')}
        </button>
        <button onClick={toggleLanguage}>{zh ? 'English' : '中文'}</button>
        <Link to="/Account/x:AccountSettings">
          <Settings size={17} />
          {tr('账号设置', 'Settings')}
        </Link>
        <button
          data-logout
          title={tr(
            '仅退出邮箱，共享设备上还需退出企业工作台',
            'Signs out of mail only. Also sign out of the portal on shared devices.',
          )}
          onClick={leave}
        >
          <LogOut size={17} />
          {tr('退出邮箱', 'Sign out')}
        </button>
      </header>
      <div className="mn-frame" inert={!!draft || signature}>
        <aside>
          <button
            disabled={busy || !identity}
            className="mn-primary"
            data-compose
            onClick={() => {
              show('');
              void compose({ kind: 'new' });
            }}
          >
            <FilePenLine size={18} />
            {tr('写邮件', 'Compose')}
          </button>
          {nav
            .filter(([key]) => key !== 'archive' || !!folder(key))
            .map(([key, title, Icon]) => (
              <button key={key} data-tab={key} aria-current={key === tab ? 'page' : undefined} onClick={() => go(key)}>
                <Icon size={18} />
                {title}
                {!!folder(key)?.unreadEmails && <b>{folder(key)?.unreadEmails}</b>}
              </button>
            ))}
        </aside>
        <main>
          <div className="mn-tools">
            <h1>{topic}</h1>
            {!calendar ? (
              <form
                key={tab}
                onSubmit={(e) => {
                  e.preventDefault();
                  setQ(String(new FormData(e.currentTarget).get('text') ?? '').trim());
                  setOffset(0);
                  setMessage('');
                }}
              >
                <input
                  name="text"
                  type="search"
                  placeholder={
                    mail ? tr('在当前文件夹搜索', 'Search this folder') : tr('姓名或邮箱地址', 'Name or email')
                  }
                />
                <button aria-label={tr('搜索', 'Search')}>
                  <Search size={18} />
                </button>
              </form>
            ) : (
              <input
                type="date"
                required
                value={day}
                onChange={(e) => {
                  if (e.target.value) {
                    setDay(e.target.value);
                    setOffset(0);
                  }
                }}
              />
            )}
            <button
              aria-label={tr('刷新', 'Refresh')}
              onClick={() => void cache.invalidateQueries({ queryKey: prefix })}
            >
              <RefreshCw size={17} />
            </button>
          </div>
          {!draft && feedback}
          {(calendar || tab === 'contacts') && (
            <form
              key={tab}
              className="mn-add"
              onSubmit={(e) => {
                e.preventDefault();
                void create(e.currentTarget);
              }}
            >
              <input
                name="title"
                required
                placeholder={calendar ? tr('日程或会议主题', 'Event title') : tr('姓名', 'Name')}
              />
              {calendar ? (
                <>
                  <select
                    name="repeat"
                    aria-label={tr('周期', 'Repeat')}
                    value={repeat}
                    onChange={(e) => frequency(e.target.value)}
                  >
                    <option value="">{tr('不重复', 'Once')}</option>
                    <option value="daily">{tr('按天', 'Daily')}</option>
                    <option value="weekly">{tr('按周', 'Weekly')}</option>
                    <option value="monthly">{tr('按月', 'Monthly')}</option>
                    <option value="yearly">{tr('按年', 'Yearly')}</option>
                  </select>
                  {repeat && (
                    <>
                      <label>
                        {tr('间隔', 'Interval')}{' '}
                        <input type="number" name="interval" min="1" max="30" defaultValue="1" required />
                      </label>
                      <label>
                        {tr('总次数', 'Occurrences')}{' '}
                        <input type="number" name="count" min="2" max="365" defaultValue="10" required />
                      </label>
                    </>
                  )}
                  <input name="description" placeholder={tr('会议地点、链接或议程', 'Location, link or agenda')} />
                  <input name="time" type="time" required defaultValue="09:00" />
                  <label>
                    <input name="duration" type="number" min="1" max="1440" defaultValue="30" required />
                    {tr(' 分钟', ' min')}
                  </label>
                  <input
                    name="guests"
                    placeholder={tr('受邀人邮箱，逗号分隔（可选）', 'Invitees, comma separated (optional)')}
                  />
                </>
              ) : (
                <input type="email" name="email" required placeholder={tr('邮箱地址', 'Email')} />
              )}
              <button disabled={busy} className="mn-primary">
                {calendar ? tr('创建日程并邀请', 'Schedule') : tr('添加联系人', 'Add contact')}
              </button>
            </form>
          )}
          <div className={'mn-panes ' + (message ? 'mn-reading' : '')}>
            <section>
              {list.isFetching && <p>{tr('正在加载…', 'Loading…')}</p>}
              {!issue && !list.isFetching && !list.data?.length && (
                <p className="mn-muted">
                  {tab === 'directory' && !q
                    ? tr('输入姓名或邮箱搜索企业员工', 'Search by name or email')
                    : tr('暂无记录', 'No results')}
                </p>
              )}
              {list.data?.map((item) =>
                calendar ? (
                  <Meeting
                    key={item.id}
                    item={item}
                    identities={identities.data || []}
                    api={api}
                    tr={tr}
                    busy={busy}
                    run={(job, msg) =>
                      void execute(async () => {
                        await job();
                        await refresh();
                        show(msg);
                      })
                    }
                  />
                ) : (
                  <button
                    key={item.id}
                    data-record={item.id}
                    className={'mn-item ' + (mail && !item.keywords?.$seen ? 'mn-unread' : '')}
                    aria-current={message === item.id ? 'page' : undefined}
                    onClick={() => {
                      if (mail) void open(item);
                      else if (!calendar && address(item)) void compose({ kind: 'new', to: address(item)! });
                    }}
                  >
                    <span>
                      <strong>
                        {calendar
                          ? item.title
                          : contacts
                            ? nameOf(item) || address(item)
                            : (tab === 'sent' || tab === 'drafts' ? item.to : item.from)?.[0]?.email || '—'}
                      </strong>
                      {item.hasAttachment && <Paperclip size={14} />}
                      <small>{date(item.receivedAt)}</small>
                    </span>
                    <span>
                      {mail
                        ? item.subject || noSubject
                        : calendar
                          ? item.start?.replace('T', ' ') + ' ' + (item.timeZone ?? '')
                          : address(item)}
                    </span>
                    {mail && <small>{item.preview}</small>}
                  </button>
                ),
              )}
              {(offset > 0 || list.data?.length === 30) && (
                <div className="mn-tools">
                  <button
                    disabled={!offset}
                    onClick={() => {
                      setOffset(offset - 30);
                      setMessage('');
                    }}
                  >
                    {tr('上一页', 'Previous')}
                  </button>
                  <button
                    disabled={list.data?.length !== 30}
                    onClick={() => {
                      setOffset(offset + 30);
                      setMessage('');
                    }}
                  >
                    {tr('下一页', 'Next')}
                  </button>
                </div>
              )}
            </section>
            {mail && (
              <article>
                {!row ? (
                  <p className="mn-muted">
                    {message ? tr('正在读取…', 'Loading…') : tr('选择一封邮件阅读', 'Select a message')}
                  </p>
                ) : (
                  <>
                    <div className="mn-tools">
                      <button onClick={() => setMessage('')}>{tr('返回', 'Back')}</button>
                      {(tab === 'drafts' ? (['edit'] as const) : (['reply', 'all', 'forward'] as const)).map((kind) => (
                        <button key={kind} data-action={kind} onClick={() => void compose({ kind, row })}>
                          {
                            {
                              edit: tr('编辑草稿', 'Edit draft'),
                              reply: tr('回复', 'Reply'),
                              all: tr('全部回复', 'Reply all'),
                              forward: tr('转发', 'Forward'),
                            }[kind]
                          }
                        </button>
                      ))}
                      {tab !== 'trash' && folder('trash') && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void execute(async () => {
                              await api.change('Email', { mailboxIds: { [folder('trash')!.id]: true } }, row.id);
                              setMessage('');
                              await refresh();
                            })
                          }
                        >
                          {tr('移至已删除', 'Move to trash')}
                        </button>
                      )}
                    </div>
                    <h2>{row.subject || noSubject}</h2>
                    <p>
                      {row.from?.map((a) => a.email).join(', ')} → {row.to?.map((a) => a.email).join(', ')}
                    </p>
                    {!!row.cc?.length && (
                      <p>
                        {tr('抄送', 'Cc')} · {row.cc.map((a) => a.email).join(', ')}
                      </p>
                    )}
                    {(tab === 'sent' || tab === 'drafts') && !!row.bcc?.length && (
                      <p>
                        {tr('密送', 'Bcc')} · {row.bcc.map((a) => a.email).join(', ')}
                      </p>
                    )}
                    <small>{date(row.receivedAt)}</small>
                    <MessageDetails key={row.id} api={api} row={row} recipient={identity?.email || ''} tr={tr} />
                    {row.htmlBody?.length ? (
                      <div
                        className="mn-render"
                        dangerouslySetInnerHTML={{
                          __html:
                            clean(row.htmlBody.map((p) => row.bodyValues?.[p.partId]?.value || '').join('')) ||
                            escaped(plainText(row)),
                        }}
                      />
                    ) : (
                      <pre>{plainText(row)}</pre>
                    )}
                    {row.attachments?.map((part, i) => (
                      <button key={i} disabled={busy} onClick={() => void execute(() => api.download(part))}>
                        <Paperclip size={15} />
                        {part.name || tr('下载附件', 'Download attachment')}
                      </button>
                    ))}
                  </>
                )}
              </article>
            )}
          </div>
        </main>
      </div>

      {signature && identity && (
        <SignatureEditor
          identity={identity}
          tr={tr}
          close={() => sign(false)}
          save={async (values) => {
            await api.change('Identity', values, identity.id);
            await cache.invalidateQueries({ queryKey: [...prefix, 'identity'] });
            sign(false);
            show(tr('签名已保存', 'Signature saved'));
          }}
        />
      )}
      {draft && (
        <Composer
          initial={draft}
          companyHtml={companyHtml}
          api={api}
          tr={tr}
          identities={identities.data ?? []}
          drafts={folder('drafts')?.id || ''}
          sent={folder('sent')?.id}
          refresh={() => void cache.invalidateQueries({ queryKey: prefix })}
          finish={(action) => {
            setDraft(null);
            if (!action) return;
            go(action === 'sent' ? 'sent' : 'drafts');
            show(
              action === 'unknown'
                ? tr('发送未确认，请检查已发送和草稿箱，避免重复发送。', 'Check Sent and Drafts before retrying.')
                : action === 'sent'
                  ? tr('邮件已提交发送', 'Message submitted')
                  : tr('草稿已保存', 'Draft saved'),
              action === 'unknown',
            );
            void cache.invalidateQueries({ queryKey: prefix });
          }}
        />
      )}
    </div>
  );
}

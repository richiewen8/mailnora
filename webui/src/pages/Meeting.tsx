// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { mailbox, type Item } from './workspaceApi';
import type { Tr } from './Composer';

function minutes(duration?: string) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(duration || '');
  return m ? Number(m[1] || 0) * 60 + Number(m[2] || 0) : 0;
}
type Props = {
  item: Item;
  identities: Item[];
  api: ReturnType<typeof mailbox>;
  tr: Tr;
  busy: boolean;
  run: (job: () => Promise<void>, message: string) => void;
};
export function Meeting({ item, identities, api, tr, busy, run }: Props) {
  const [edit, setEdit] = useState(false);
  const [series, setSeries] = useState(false);
  const occurrence = !!item.baseEventId && item.baseEventId !== item.id;
  const members = Object.entries(item.participants || {});
  const emailOf = (s?: string) => s?.replace(/^mailto:/i, '');
  const mine = (s?: string) => !!s && identities.some((i) => i.email?.toLowerCase() === s.toLowerCase());
  const owner =
    item.isOrigin ??
    (item.organizerCalendarAddress
      ? mine(emailOf(item.organizerCalendarAddress))
      : !members.length || members.some(([, p]) => p.roles?.owner && mine(emailOf(p.calendarAddress) || p.email)));
  if (item.status === 'cancelled')
    return (
      <div className="mn-event" data-record={item.id}>
        <h2>
          {tr('已取消', 'Cancelled')} · <s>{item.title}</s>
        </h2>
        <p>
          {item.start?.replace('T', ' ')} {item.timeZone}
        </p>
      </div>
    );
  const choices: Record<string, string> = {
    accepted: tr('接受', 'Accept'),
    tentative: tr('暂定', 'Tentative'),
    declined: tr('拒绝', 'Decline'),
  };
  const length = minutes(item.duration);
  function update(form: HTMLFormElement) {
    if (!occurrence || !owner) return;
    const values = new FormData(form);
    const value = (key: string) => String(values.get(key) || '');
    const start = value('start');
    const patch: Record<string, string> = {};
    if (value('title') !== item.title) patch.title = value('title').trim();
    if (value('description') !== (item.description || '')) patch.description = value('description');
    if (start !== item.start?.slice(0, 16)) patch.start = start + ':00';
    if (value('minutes') && Number(value('minutes')) !== length) patch.duration = 'PT' + value('minutes') + 'M';
    if (!Object.keys(patch).length) return setEdit(false);
    run(
      async () => {
        await api.change('CalendarEvent', patch, item.id, { sendSchedulingMessages: true });
        setEdit(false);
      },
      tr('已修改本次日程，请按新日期查看', 'Occurrence updated. Check the new date.'),
    );
  }
  return (
    <div className="mn-event" data-record={item.id}>
      <h2>{item.title}</h2>
      <p>
        {item.start?.replace('T', ' ')} {item.timeZone} {length > 0 && length + tr(' 分钟', ' min')}{' '}
        {(item.recurrenceId || item.recurrenceRule || occurrence) && tr(' · 周期日程', ' · Recurring')}
      </p>
      <p>{item.description}</p>
      {owner && occurrence && (
        <div className="mn-tools">
          {!edit && (
            <>
              <button data-edit-one disabled={busy} onClick={() => setEdit(true)}>
                {tr('修改本次', 'Edit occurrence')}
              </button>
              <button
                data-cancel-one
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      [
                        item.title,
                        item.start,
                        tr(
                          '仅取消此次日程，并通知受邀人？其他日期保持不变。',
                          'Cancel only this occurrence and notify guests? Other dates remain unchanged.',
                        ),
                      ].join(' · '),
                    )
                  )
                    run(() => api.cancelOccurrence(item), tr('已取消本次日程', 'Occurrence cancelled'));
                }}
              >
                {tr('取消本次', 'Cancel occurrence')}
              </button>
            </>
          )}
          {edit && (
            <form
              className="mn-tools"
              onSubmit={(e) => {
                e.preventDefault();
                update(e.currentTarget);
              }}
            >
              <label>
                {tr('主题', 'Title')} <input name="title" required pattern=".*\S.*" defaultValue={item.title} />
              </label>
              <label>
                {tr('开始', 'Start')} {item.timeZone}{' '}
                <input name="start" type="datetime-local" required defaultValue={item.start?.slice(0, 16)} />
              </label>
              {length > 0 && length <= 1440 && (
                <label>
                  {tr('分钟', 'Minutes')}{' '}
                  <input type="number" name="minutes" min="1" max="1440" required defaultValue={length} />
                </label>
              )}
              <label>
                {tr('地点或议程', 'Location or agenda')} <input name="description" defaultValue={item.description} />
              </label>
              <button data-save-one className="mn-primary" disabled={busy}>
                {tr('仅保存本次', 'Save occurrence')}
              </button>
              <button type="button" disabled={busy} onClick={() => setEdit(false)}>
                {tr('返回', 'Back')}
              </button>
            </form>
          )}
        </div>
      )}
      {members.map(([key, p]) => {
        const email = emailOf(p.calendarAddress) || p.email;
        return (
          <div key={key} className="mn-tools">
            {email} ·{' '}
            {p.roles?.owner
              ? tr('组织者', 'Organizer')
              : choices[p.participationStatus || ''] || tr('待回复', 'Pending')}
            {mine(email) && !owner && !p.roles?.owner && (
              <>
                {occurrence && (
                  <select
                    aria-label={tr('回复范围', 'Response scope')}
                    value={series ? 'series' : 'one'}
                    onChange={(e) => setSeries(e.target.value === 'series')}
                  >
                    <option value="one">{tr('仅回复本次', 'This occurrence')}</option>
                    <option value="series">{tr('回复整个系列', 'Entire series')}</option>
                  </select>
                )}
                {Object.entries(choices).map(([status, title]) => (
                  <button
                    key={status}
                    data-rsvp={status}
                    disabled={busy || (!series && status === p.participationStatus)}
                    onClick={() => {
                      if (series && !confirm(tr('确认回复整个系列？', 'Respond to the entire series?'))) return;
                      run(
                        async () => {
                          await api.change(
                            'CalendarEvent',
                            {
                              ['participants/' +
                              key.replaceAll('~', '~0').replaceAll('/', '~1') +
                              '/participationStatus']: status,
                            },
                            series && occurrence ? item.baseEventId : item.id,
                            { sendSchedulingMessages: true },
                          );
                          setSeries(false);
                        },
                        tr('已提交会议回复', 'Response submitted'),
                      );
                    }}
                  >
                    {title}
                  </button>
                ))}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

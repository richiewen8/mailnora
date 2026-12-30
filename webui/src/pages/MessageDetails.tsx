// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { inspectMessage } from './messageTrace';
import type { Item, mailbox } from './workspaceApi';

type Mode = 'trace' | 'source' | 'download';
export function MessageDetails({
  api,
  row,
  recipient,
  tr,
}: {
  api: ReturnType<typeof mailbox>;
  row: Item;
  recipient: string;
  tr: (cn: string, en: string) => string;
}) {
  const active = useRef<AbortController | null>(null);
  const [mode, setMode] = useState<Mode>();
  const [source, setSource] = useState('');
  const [cut, setCut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  function close() {
    active.current?.abort();
    setMode(undefined);
    setSource('');
    setBusy(false);
    setFailed(false);
  }
  async function open(target: Mode) {
    close();
    if (target === mode) return;
    const task = new AbortController();
    active.current = task;
    setMode(target);
    setBusy(true);
    try {
      const res = await api.original(row.id, task.signal);
      if (target === 'download') {
        const blob = await res.blob();
        task.signal.throwIfAborted();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'message-' + row.id + '.eml';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        setMode(undefined);
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) throw Error();
      const decoder = new TextDecoder();
      const limit = target === 'trace' ? 262144 : 2097152;
      let text = '',
        ended = false;
      try {
        while (text.length <= limit) {
          const part = await reader.read();
          if (part.done) {
            text += decoder.decode();
            ended = true;
            break;
          }
          text += decoder.decode(part.value, { stream: true });
          if (target === 'trace' && /\r?\n\r?\n/.test(text)) {
            text = text.split(/\r?\n\r?\n/, 1)[0];
            ended = true;
            break;
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      task.signal.throwIfAborted();
      if (!text || (!ended && target === 'trace')) throw Error();
      setCut(!ended || text.length > limit);
      setSource(text.slice(0, limit));
    } catch {
      if (!task.signal.aborted) setFailed(true);
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }
  const data =
    mode === 'trace' && source
      ? inspectMessage(source, location.hostname, row.from?.length === 1 ? row.from[0].email || '' : '', recipient)
      : null;
  const unknown = tr('未记录', 'Not recorded');
  return (
    <div className="mn-inspect">
      <div className="mn-tools">
        <button aria-expanded={mode === 'trace'} onClick={() => void open('trace')}>
          {tr('认证与投递详情', 'Authentication & delivery')}
        </button>
        <button aria-expanded={mode === 'source'} onClick={() => void open('source')}>
          {tr('查看邮件原文', 'View source')}
        </button>
        <button disabled={busy} onClick={() => void open('download')}>
          {tr('下载 .eml', 'Download .eml')}
        </button>
        {mode && <button onClick={close}>{tr('关闭', 'Close')}</button>}
      </div>
      {busy && <p role="status">{tr('正在读取…', 'Loading…')}</p>}
      {failed && (
        <p role="alert">
          {tr('无法读取邮件，请刷新并确认访问权限。', 'Cannot read message. Refresh and check access.')}
        </p>
      )}
      {mode === 'source' && source && (
        <>
          {cut && (
            <p>
              {tr(
                '仅预览前 2 Mi 个字符，下载可获取完整原文。',
                'Preview limited to 2 Mi characters. Download for full source.',
              )}
            </p>
          )}
          <pre dir="ltr">{source}</pre>
        </>
      )}
      {data && (
        <div className="mn-trace">
          <strong>
            {data.sameDomain === undefined
              ? tr('来源未知', 'Unknown origin')
              : data.sameDomain
                ? tr('内部邮件（同域）', 'Internal (same domain)')
                : tr('外部邮件（跨域）', 'External (other domain)')}
          </strong>
          <p>
            {tr(
              '按发件地址与邮箱域名分类。以下为邮件头记录，可能被伪造，未重新验签。',
              'Based on sender and mailbox domains. Headers can be forged. No independent verification.',
            )}
          </p>
          <div className="mn-checks">
            {['dkim', 'spf', 'dmarc'].map((key) => (
              <div key={key}>
                <b>{key.toUpperCase()}</b>
                <br />
                {data.results.get(key)?.join(' / ') || unknown}
              </div>
            ))}
          </div>
          <dl>
            <dt>{tr('DKIM 签名 · 域名 / 选择器 / 算法', 'DKIM · domain / selector / algorithm')}</dt>
            <dd>{data.signatures.join(' • ') || tr('未发现签名头', 'No signature header')}</dd>
            <dt>{tr('接收时间', 'Received')}</dt>
            <dd>{row.receivedAt ? new Date(row.receivedAt).toLocaleString() : unknown}</dd>
            <dt>Delivered-To</dt>
            <dd>{data.delivered || unknown}</dd>
            <dt>Message-ID</dt>
            <dd>{data.messageId || unknown}</dd>
            <dt>{tr('投递路径 · 最近一跳在前', 'Delivery path · newest first')}</dt>
            {data.hops.length ? data.hops.map((hop, i) => <dd key={i}>{hop}</dd>) : <dd>{unknown}</dd>}
          </dl>
          {data.authHeaders.length > 0 && (
            <details>
              <summary>{tr('原始认证头', 'Raw authentication headers')}</summary>
              <pre>{data.authHeaders.join('\n')}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

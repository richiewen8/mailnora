// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { clean, plainText, signatureHtml, type Item } from './workspaceApi';
import type { Tr } from './Composer';

import { shrink } from './company';
export function SignatureEditor({
  identity,
  tr,
  close,
  save,
}: {
  identity: Item;
  tr: Tr;
  close: () => void;
  save: (values: { htmlSignature: string; textSignature: string }) => Promise<void>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [original] = useState(() => signatureHtml(identity));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [logo, setLogo] = useState(() => original.includes('<img '));
  useEffect(() => {
    ref.current!.innerHTML = original;
    ref.current!.focus();
  }, [original]);
  async function insert(file: File) {
    setBusy(true);
    setError('');
    try {
      const src = await shrink(file);
      const img = document.createElement('img');
      img.src = src;
      img.alt = 'Logo';
      const old = ref.current!.querySelector('img');
      if (old) old.replaceWith(img);
      else ref.current!.append(document.createElement('br'), img);
      setLogo(true);
    } catch {
      setError(tr('请选择不超过 5 MB 的 PNG 或 JPEG 图片', 'Choose a PNG or JPEG up to 5 MB'));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    const htmlSignature = clean(ref.current!.innerHTML);
    if (new TextEncoder().encode(htmlSignature).length > 102400)
      return setError(tr('签名过大，请缩小图片或减少文字', 'Signature too large. Reduce the image or text.'));
    const textSignature = plainText({
      id: '',
      htmlBody: [{ partId: 's' }],
      bodyValues: { s: { value: htmlSignature } },
    }).trim();
    setBusy(true);
    try {
      await save({
        textSignature,
        htmlSignature: textSignature || htmlSignature.includes('<img ') ? htmlSignature : '',
      });
    } catch {
      setError(
        tr('签名未保存，请检查大小限制、网络和权限', 'Signature not saved. Check size limit, network and permissions.'),
      );
      setBusy(false);
    }
  }
  return (
    <div className="mn-overlay">
      <form
        className="mn-editor"
        role="dialog"
        aria-modal="true"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>
          {tr('邮件签名', 'Signature')} · {identity.email}
        </h2>
        <small>
          {tr(
            '用于新邮件、回复和转发。清空后保存可关闭签名。',
            'Used for new mail, replies and forwards. Clear and save to disable.',
          )}
        </small>
        <fieldset disabled={busy}>
          <div className="mn-tools">
            {[
              ['bold', tr('加粗', 'Bold')],
              ['italic', tr('斜体', 'Italic')],
              ['underline', tr('下划线', 'Underline')],
              ['insertUnorderedList', tr('项目符号', 'Bullets')],
              ['removeFormat', tr('清除格式', 'Clear formatting')],
            ].map(([cmd, title]) => (
              <button
                type="button"
                key={cmd}
                data-sign-format={cmd}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  ref.current!.focus();
                  document.execCommand(cmd);
                }}
              >
                {title}
              </button>
            ))}
          </div>
          <div
            role="textbox"
            aria-label={tr('签名内容', 'Signature content')}
            data-sign-content
            className="mn-rich"
            ref={ref}
            contentEditable={!busy}
            onDrop={(e) => e.preventDefault()}
            onPaste={(e) => {
              e.preventDefault();
              document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
            }}
            onInput={(e) => setLogo(!!e.currentTarget.querySelector('img'))}
          />
          <div className="mn-tools">
            <label>
              {tr('公司 Logo', 'Company logo')}{' '}
              <input
                type="file"
                data-logo
                accept="image/png,image/jpeg"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void insert(file);
                }}
              />
            </label>
            {logo && (
              <button
                type="button"
                onClick={() => {
                  ref.current!.querySelector('img')?.remove();
                  setLogo(false);
                }}
              >
                {tr('移除 Logo', 'Remove logo')}
              </button>
            )}
          </div>
          <small>PNG / JPEG · ≤ 5 MB · {tr('自动缩放至', 'Resized to')} 320 × 120 px</small>
          {error && (
            <p role="alert" className="mn-error">
              {error}
            </p>
          )}
          <div className="mn-tools">
            <button data-sign-save className="mn-primary">
              {tr('保存', 'Save')}
            </button>
            <button type="button" onClick={close}>
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}

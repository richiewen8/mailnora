// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { signatureApi, shrink, renderSignature, type Profile, type Policy } from './company';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
const empty = { name: '', department: '', title: '', phone: '' };
const example = ['{{name}}', '{{department}}', '{{title}}', '{{phone}}', '{{email}}'].join('\n');
type Config = { settings: Policy; domain: string };
export default function Signatures() {
  const { i18n } = useTranslation();
  const tr = (cn: string, en: string) => (i18n.language.startsWith('zh') ? cn : en);
  const [domain, zone] = useState('');
  const [config, set] = useState<Config>();
  const [profile, person] = useState<Profile>();
  const [email, address] = useState('');
  const [notice, show] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState(false);
  const settings = config?.settings;
  function patch(changes: Partial<Policy>) {
    if (config) set({ ...config, settings: { ...config.settings, ...changes } });
  }
  function load(value: Config) {
    zone(value.domain);
    set({ ...value, settings: { ...value.settings, template: value.settings.template || example } });
    person(undefined);
    address('');
  }
  async function run(job: () => Promise<void>) {
    if (busy) return;
    lock(true);
    show('');
    fail(false);
    try {
      await job();
    } catch {
      fail(true);
      show(
        tr(
          '操作未完成，请核对管理授权、主域名、员工主邮箱、模板及图片大小。',
          'Check authorization, primary domain, primary mailbox, template and image size.',
        ),
      );
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    let alive = true;
    signatureApi<Config>('settings')
      .then((value) => {
        if (alive) load(value);
      })
      .catch(() => {
        if (alive) {
          fail(true);
          show(tr('读取失败，请检查管理员权限', 'Cannot load settings. Check admin access.'));
        }
      });
    return () => {
      alive = false;
    };
  }, []);
  const saved = () => show(tr('已保存', 'Saved'));
  return (
    <main className="mx-auto max-w-5xl space-y-5 p-6">
      <Link className="underline" to="/">
        {tr('返回管理后台', 'Back to administration')}
      </Link>
      <h1 className="text-2xl font-bold">{tr('企业邮件签名', 'Company signatures')}</h1>
      <p>
        {tr(
          '按邮箱主域统一配置，新写、回复和转发时自动使用。关闭后恢复员工个人签名，已有草稿保持不变。',
          'Applies to new messages, replies and forwards in Webmail. Disable to resume personal signatures. Existing drafts stay unchanged.',
        )}
      </p>
      <p role="status" className={error ? 'text-destructive' : 'text-primary'}>
        {notice}
      </p>
      <fieldset disabled={busy} className="space-y-5">
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => load(await signatureApi<Config>('settings', { domain: domain.trim() })));
          }}
        >
          <label>
            {tr('邮箱主域名', 'Primary domain')}
            <Input required value={domain} onChange={(e) => zone(e.target.value)} />
          </label>
          <Button variant="secondary">{tr('加载域配置', 'Load domain')}</Button>
        </form>
        {settings && config.domain === domain && (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="space-y-4">
              <section className="tile space-y-4 p-5">
                <label>
                  <input
                    type="checkbox"
                    data-company-enable
                    checked={settings.enabled}
                    onChange={(e) => patch({ enabled: e.target.checked })}
                  />{' '}
                  {tr('启用企业统一签名', 'Enable company signatures')}
                </label>
                <p className="text-sm">
                  {tr(
                    '点击字段插入模板。单独一行的姓名会加粗，资料为空时自动隐藏对应行。',
                    'Click to insert a field. A name on its own line is bold. Lines with missing fields are hidden.',
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  {example.split('\n').map((t) => (
                    <Button
                      key={t}
                      variant="secondary"
                      onClick={() => patch({ template: settings.template + '\n' + t })}
                    >
                      {t}
                    </Button>
                  ))}
                </div>
                <textarea
                  data-template
                  className="min-h-44 w-full rounded-xl border p-3"
                  value={settings.template}
                  onChange={(e) => patch({ template: e.target.value })}
                />
                <label className="block">
                  {tr('公司 Logo', 'Company logo')} · PNG / JPEG ≤ 5 MB
                  <input
                    className="block max-w-full"
                    type="file"
                    data-company-logo
                    accept="image/png,image/jpeg"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void run(async () => patch({ logo: await shrink(f) }));
                    }}
                  />
                </label>
                {settings.logo && (
                  <Button variant="secondary" onClick={() => patch({ logo: '' })}>
                    {tr('移除图片', 'Remove logo')}
                  </Button>
                )}
                <Button
                  data-company-save
                  onClick={() =>
                    void run(async () => {
                      await signatureApi('save', { domain, settings });
                      saved();
                    })
                  }
                >
                  {tr('保存域签名', 'Save domain signature')}
                </Button>
              </section>
              <section className="tile space-y-3 p-5">
                <h2 className="font-semibold">{tr('签名预览', 'Signature preview')}</h2>
                <div
                  className="break-words"
                  dangerouslySetInnerHTML={{
                    __html: renderSignature({
                      settings,
                      email: profile ? email : 'user@' + domain,
                      profile: profile || {
                        ...empty,
                        name: tr('示例员工', 'Sample user'),
                        department: tr('技术部', 'Engineering'),
                        title: tr('工程师', 'Engineer'),
                        phone: '010-00000000',
                      },
                    }),
                  }}
                />
              </section>
            </div>
            <section className="tile space-y-4 p-5">
              <h2 className="font-semibold">{tr('员工签名资料', 'Employee profile')}</h2>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    if (!email.endsWith('@' + domain)) throw Error();
                    person((await signatureApi<{ profile: Profile }>('profile', { email })).profile);
                  });
                }}
              >
                <Input
                  name="email"
                  required
                  type="email"
                  value={email}
                  placeholder={'user@' + domain}
                  onChange={(e) => {
                    address(e.target.value.trim().toLowerCase());
                    person(undefined);
                  }}
                />
                <Button data-load-profile variant="secondary">
                  {tr('查询员工', 'Load employee')}
                </Button>
              </form>
              {profile && (
                <>
                  {(Object.keys(empty) as (keyof Profile)[]).map((key, i) => (
                    <label className="block" key={key}>
                      {
                        [
                          tr('姓名', 'Name'),
                          tr('部门', 'Department'),
                          tr('职位', 'Job title'),
                          tr('办公电话', 'Office phone'),
                        ][i]
                      }
                      <Input
                        name={key}
                        value={profile[key]}
                        onChange={(e) => person({ ...profile, [key]: e.target.value })}
                      />
                    </label>
                  ))}
                  <Button
                    data-save-profile
                    onClick={() =>
                      void run(async () => {
                        await signatureApi('save_profile', { email, profile });
                        saved();
                      })
                    }
                  >
                    {tr('保存员工资料', 'Save employee')}
                  </Button>
                </>
              )}
              <p className="text-sm">
                {tr(
                  '邮箱取自主账号。姓名留空时使用账号显示名称或用户名。请只填写可对外公开的办公资料。',
                  'The primary address is automatic. A blank name uses the display name or username. Only enter public business details.',
                )}
              </p>
            </section>
          </div>
        )}
      </fieldset>
    </main>
  );
}

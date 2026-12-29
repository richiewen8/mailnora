// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiFetchJson } from '@/services/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getBasePath } from '@/lib/basePath';

type Policy = {
  auto_bind_verified_email: boolean;
  auto_create_verified_email: boolean;
  allowed_domains: string[];
  default_quota_mib: number;
  receive_only: boolean;
};
type Settings = {
  issuer: string; client_id: string; default_domain: string; required_role: string | null;
  shared_store: boolean; policy: Policy;
};
type Binding = { email: string; bound: boolean; suspended: boolean; frozen: boolean; subject: string | null };

function request<T>(action: string, data: object = {}) {
  return apiFetchJson<T>('/api/enterprise', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...data }), signal: AbortSignal.timeout(20000),
  });
}

export default function Enterprise() {
  const { i18n } = useTranslation();
  const say = (zh: string, en: string) => i18n.language.startsWith('zh') ? zh : en;
  const [settings, setSettings] = useState<Settings>();
  const [domains, setDomains] = useState('');
  const [address, setAddress] = useState('');
  const [binding, setBinding] = useState<Binding>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const policy = settings?.policy;
  const change = (values: Partial<Policy>) => {
    if (settings) setSettings({ ...settings, policy: { ...settings.policy, ...values } });
    setNotice('');
  };
  async function run(action: string) {
    setBusy(true);
    setNotice('');
    setFailed(false);
    try {
      if (action === 'settings' || action === 'save') {
        const result = await request<Settings>(action, action === 'save'
          ? { policy: { ...policy, allowed_domains: domains.trim().toLowerCase().split(/[,，\s]+/).filter(Boolean) } } : {});
        setSettings(result);
        setDomains(result.policy.allowed_domains.join(', '));
        if (action === 'save') setNotice(say('策略已保存，后续登录生效。', 'Policy saved for subsequent sign-ins.'));
      } else if (action === 'test') {
        await request('test');
        setNotice(say('发现文档可用，发行者和客户端配置一致。仍需实际登录验证授权。',
          'Discovery succeeded. Issuer and client match the active configuration. Test a real login to verify access.'));
      } else {
        const email = address.trim();
        if (action !== 'status') await request(action, { email });
        setBinding(await request<Binding>('status', { email }));
      }
    } catch {
      setFailed(true);
      setBinding(undefined);
      setNotice(action === 'settings' || action === 'test'
        ? say('请确认管理员权限、服务器 OIDC 配置、内网 DNS 和证书信任。', 'Check administrator access, OIDC configuration, DNS and CA trust.')
        : action === 'save' ? say('保存失败，请核对主域名、存储与容量。', 'Save failed. Check primary domains, storage and quota.')
        : say('操作失败，请核对普通员工的主邮箱和权限。', 'Check the employee primary address and your permissions.'));
    } finally { setBusy(false); }
  }
  useEffect(() => { if (getBasePath() === '/admin') void run('settings'); }, []);
  if (getBasePath() !== '/admin') return <Link to="/">{say('返回', 'Back')}</Link>;
  return <main className="mx-auto h-screen w-full max-w-3xl overflow-y-auto px-5 py-8 text-foreground">
    <Link to="/" className="text-sm underline">← {say('管理后台', 'Administration')}</Link>
    <h1 className="page-title my-5">{say('企业统一认证', 'Enterprise sign-in')}</h1>
    {notice && <p role="status" className={failed ? 'mb-4 text-destructive' : 'mb-4 text-sm'}>{notice}</p>}
    {settings && policy && <fieldset disabled={busy} className="space-y-5">
      <section className="tile space-y-3 p-5">
        <h2 className="font-semibold">{say('身份提供方', 'Identity provider')}</h2>
        <p className="break-all text-sm">{settings.issuer}</p>
        <p className="text-sm">Client ID · {settings.client_id} · PKCE S256</p>
        <p className="text-sm">{say('应用授权', 'Application access')} · {settings.required_role || say('由专用客户端登录策略控制', 'Dedicated client login policy')}</p>
        <p className="text-sm text-muted-foreground">{say('发行者和客户端由服务器配置文件管理。', 'Issuer and client are managed on the server.')}</p>
        <Button variant="secondary" onClick={() => run('test')}>{say('测试连接', 'Test connection')}</Button>
      </section>
      <form className="tile space-y-4 p-5" onSubmit={e => { e.preventDefault(); void run('save'); }}>
        <h2 className="font-semibold">{say('邮箱策略', 'Mailbox policy')}</h2>
        <label className="block">{say('允许的主邮箱域名，多个用逗号分隔', 'Allowed primary domains, comma separated')}
          <Input required value={domains} onChange={e => setDomains(e.target.value)} /></label>
        <label className="block"><input type="checkbox" checked={policy.auto_bind_verified_email}
          onChange={e => change({auto_bind_verified_email: e.target.checked, auto_create_verified_email: false})} /> {say('允许已验证邮箱自动绑定及登录', 'Enable verified email binding and sign-in')}</label>
        <label className="block"><input type="checkbox" checked={policy.auto_create_verified_email} disabled={!policy.auto_bind_verified_email || !settings.shared_store}
          onChange={e => change({auto_create_verified_email: e.target.checked})} /> {say('首次登录创建普通员工邮箱', 'Create employee mailbox at first sign-in')}</label>
        {!settings.shared_store && <p>{say('自动开户需要账号和数据共用数据库。', 'Provisioning requires shared registry and data storage.')}</p>}
        <label className="block">{say('新邮箱容量（MiB，0 表示沿用服务器默认值）', 'New mailbox quota (MiB, 0 inherits server defaults)')}
          <Input type="number" min={0} max={1048576} required value={policy.default_quota_mib} onChange={e => change({ default_quota_mib: Number(e.target.value) })} /></label>
        <label className="block"><input type="checkbox" checked={policy.receive_only} onChange={e => change({receive_only:e.target.checked})} /> {say('新邮箱禁止发送邮件', 'Disable sending for new mailboxes')}</label>
        <Button>{say('保存策略', 'Save policy')}</Button>
      </form>
      <form className="tile space-y-4 p-5" onSubmit={e => { e.preventDefault(); void run('status'); }}>
        <h2 className="font-semibold">{say('身份绑定管理', 'Identity bindings')}</h2>
        <label className="block">{say('员工主邮箱', 'Employee primary address')}
          <Input required type="email" value={address} placeholder={`user@${settings.default_domain}`} onChange={e => {setAddress(e.target.value);setBinding(undefined);}} /></label>
        <Button variant="secondary">{say('查询绑定', 'Look up binding')}</Button>
        {binding && <div className="space-y-2 break-all text-sm">
          <p>{binding.email} · {binding.frozen ? say('已冻结', 'Frozen') : binding.bound ? say('已绑定', 'Bound') : say('未绑定', 'Unbound')}</p>
          {binding.subject && <p>sub · {binding.subject}</p>}
          {binding.bound && <Button type="button" variant="secondary" onClick={() => run(binding.suspended ? 'resume' : 'suspend')}>
            {binding.suspended ? say('恢复统一登录', 'Resume SSO') : say('暂停统一登录', 'Suspend SSO')}</Button>}
        </div>}
      </form>
    </fieldset>}
  </main>;
}

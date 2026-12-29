/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import { type FormEvent, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Loader2 } from 'lucide-react';

import Logo from '@/components/common/Logo';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getApiBaseUrl } from '@/services/api';
import { getPortal, type Portal, startAuthFlow } from '@/services/auth/oauth';
import { errorMessage } from '@/lib/jmapErrors';
import { LOGIN_HINT_PARAM, parseLoginHint } from '@/lib/loginHint';
import { useAuthStore } from '@/stores/authStore';

export default function LoginPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const originalPath = (location.state as { from?: string } | null)?.from ?? null;
  const [searchParams] = useSearchParams();
  const [hint] = useState(() => parseLoginHint(searchParams.get(LOGIN_HINT_PARAM)));
  const [username, setUsername] = useState(hint);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const recover = (location.state as {recover?:boolean}|null)?.recover === true;
  const sessionExpired = useAuthStore((s) => s.sessionExpired);

  useDocumentTitle(t('login.title', 'Sign in'));

  const local = searchParams.get('local') === '1';
  const [portal, setPortal] = useState<Portal | null>(null);
  const [checking, setChecking] = useState(!local);

  const [domain, setDomain] = useState<string | null>(null);

  useEffect(() => {
    if (checking || (portal && !local)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`${getApiBaseUrl()}/api/login-domain`, { signal, cache: 'no-store', redirect: 'error' })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!signal.aborted && typeof data?.domain === 'string' && data.domain) setDomain(data.domain);
      })
      .catch(() => {
        // Login remains available when the server has no domain hint.
      });
    return () => controller.abort();
  }, [checking, local, portal]);

  useEffect(() => {
    if (local) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void getPortal(signal).then(async provider => {
      if (signal.aborted || !provider) return;
      setPortal(provider);
      // A direct login link (including logout) offers both choices without
      // immediately signing the user back in to an existing SSO session.
      if (recover && ['tf-mailnora', 'tf-stalwart'].includes(provider.client_id ?? '') && originalPath) {
        const key='mailnora.employee.reauth';
        const last=Number(sessionStorage.getItem(key)||0);
        if(Date.now()-last>60000){
          sessionStorage.setItem(key,String(Date.now()));
          await startAuthFlow('', originalPath, provider);
        }
      } else if (originalPath && !sessionExpired) await startAuthFlow('', originalPath, provider);
    }).catch(() => {
      if (!signal.aborted) setError(t('login.unavailable', 'Single sign-on unavailable. Try local sign-in.'));
    }).finally(() => {
      if (!signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [local, originalPath, sessionExpired, recover, t]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = username.trim();
    if (!trimmed && (!portal || local)) return;

    setError(null);
    setLoading(true);

    try {
      await startAuthFlow(local || !portal ? trimmed : '', originalPath, local ? undefined : portal ?? undefined);
    } catch (err) {
      setError(errorMessage(err, t('login.error', 'An unexpected error occurred')));
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-background px-4 py-10">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[28rem] bg-[radial-gradient(48rem_22rem_at_50%_-4rem,var(--highlight),transparent_72%)]"
        aria-hidden="true"
      />
      <div className="tile relative w-full max-w-[400px] px-7 pb-8 pt-9 sm:px-9">
        <div data-login-brand className="flex justify-center text-foreground">
          <Logo />
        </div>

        <form onSubmit={handleSubmit} className="mt-8 space-y-5">
          <div className="space-y-1.5 text-center">
            <h1 className="page-title">{document.documentElement.lang.startsWith('zh') ? '登录' : 'Sign in'}</h1>
            <p className="text-sm text-muted-foreground">
              {portal && !local ? t('login.ssoPrompt', 'Use your organization account') : t('login.prompt', 'Enter your account name to continue')}
            </p>
          </div>

          {(!portal || local) && !checking && <Input
            id="username"
            type="text"
            autoComplete="username"
            autoFocus={!hint}
            placeholder={domain ? `user@${domain}` : t('login.usernamePlaceholder', 'Enter your full email address')}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={loading}
            aria-label={t('login.prompt', 'Enter your account name to continue')}
            className="h-11 rounded-full px-5"
          />}

          {error && (
            <p className="rounded-xl bg-destructive-soft px-4 py-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          {!error && sessionExpired && (
            <p className="rounded-xl bg-info-soft px-4 py-3 text-center text-sm text-info" role="status">
              {t('errors.sessionExpired', 'Your session has expired. Please sign in again.')}
            </p>
          )}

          <Button type="submit" size="lg" className="w-full" autoFocus={!!hint} disabled={checking || loading || ((!portal || local) && !username.trim())}>
            {loading || checking ? (
              <Loader2 className="animate-spin" />
            ) : (
              <>
                {portal && !local ? t('login.sso', 'Single sign-on') : t('login.continue', 'Continue')}
                <ArrowRight />
              </>
            )}
          </Button>
          {(portal || checking || error || local) && (
            <Button asChild variant="outline" className="w-full">
              <a href={local ? '?local=0' : '?local=1'}>
                {local ? t('login.back', 'Back to sign-in') : t('login.local', 'Local sign-in')}
              </a>
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}

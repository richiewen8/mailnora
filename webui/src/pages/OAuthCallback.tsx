/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';

import { useAuthStore } from '@/stores/authStore';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { getApiBaseUrl } from '@/services/api';
import { getBasePath } from '@/lib/basePath';

import { exchangeCode, getStoredOAuthData, clearStoredOAuthData, getOAuthRedirectUri } from '@/services/auth/oauth';

const exchanges = new Map<string, ReturnType<typeof exchangeCode>>();

function exchangeCodeOnce(...args: Parameters<typeof exchangeCode>): ReturnType<typeof exchangeCode> {
  const code = JSON.stringify([args[2], args[3], args[4], args[0]]);
  let pending = exchanges.get(code);
  if (!pending) {
    pending = exchangeCode(...args);
    exchanges.set(code, pending);
    const release = () => { exchanges.delete(code); };
    void pending.then(release, release);
  }
  return pending;
}

export default function OAuthCallback() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);

  useDocumentTitle(t('oauth.title', 'Signing in'));

  useEffect(() => {
    let cancelled = false;
    async function handleCallback() {
      try {
        const code = searchParams.get('code');
        const stateParam = searchParams.get('state');
        const errorParam = searchParams.get('error');


        if (errorParam) {
          throw new Error('denied');
        }

        if (!code || !stateParam) {
          throw new Error(t('oauth.missingParams', 'Missing authorization code or state parameter'));
        }

        const { issuer, codeVerifier, tokenEndpoint, state, returnUrl, endSessionEndpoint, clientId, resource } =
          getStoredOAuthData();

        if (!state || state !== stateParam) {
          throw new Error(t('oauth.stateMismatch', 'State parameter mismatch. Please try logging in again.'));
        }

        if (!codeVerifier || !tokenEndpoint || !clientId) {
          throw new Error(t('oauth.missingData', 'Missing OAuth session data. Please try logging in again.'));
        }

        if ((clientId==='tf-mail-admin' && getBasePath()!=='/admin')|| (issuer && searchParams.get('iss') !== issuer)) {
          throw new Error('Unexpected sign-in issuer');
        }
        const redirectUri = getOAuthRedirectUri();
        const tokenResponse = await exchangeCodeOnce(
          code,
          codeVerifier,
          tokenEndpoint,
          redirectUri,
          clientId,
          resource,
        );
        if (cancelled) return;

        if (issuer) {
          if (!tokenResponse.access_token || tokenResponse.token_type?.toLowerCase() !== 'bearer') {
            throw new Error('invalid_response');
          }
          const session = await fetch(`${getApiBaseUrl()}/jmap/session`, {
            headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
            credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
          });
          if (!session.ok) throw new Error([401,403].includes(session.status) ? 'denied' : 'session');
          const data = await session.json();
          if (!data.accounts || !Object.keys(data.accounts).length) throw new Error('session');
          if (cancelled) return;
        }
        useAuthStore
          .getState()
          .setTokens(
            tokenResponse.access_token,
            tokenResponse.refresh_token ?? null,
            tokenResponse.expires_in ?? Number.NaN,
            tokenEndpoint,
            endSessionEndpoint,
            clientId,
            resource,
          );

        clearStoredOAuthData();

        const basePath = getBasePath();
        const stripBase = (p: string) => (basePath && p.startsWith(basePath) ? p.slice(basePath.length) || '/' : p);
        const candidate = returnUrl ? stripBase(returnUrl) : '/';
        const isAuthPath =
          candidate === '/login' ||
          candidate.startsWith('/login?') ||
          candidate === '/oauth/callback' ||
          candidate.startsWith('/oauth/callback?');
        const destination = isAuthPath ? '/' : candidate;
        navigate(destination, { replace: true });
      } catch (err) {
        if (cancelled) return;
        const delegated=getStoredOAuthData().clientId==='tf-mail-admin'
        clearStoredOAuthData();
        if(delegated){
          setError(document.documentElement.lang.startsWith('zh')?'管理员登录未完成。请确认已由另一名管理员批准，审批后重新登录。若仍失败，请检查授权服务。':'Admin sign-in failed. Verify second-person approval and sign in again after approval. Check the authorization service if needed.')
          return
        }
        setError(err instanceof Error && err.message === 'denied'
          ? t('login.ssoDenied', 'Sign-in denied. Ask IT to check app access, verified email, and mailbox status.')
          : t('login.retryAuth', 'Sign-in could not finish. Start again from the portal or try local sign-in.'));
      }
    }

    void handleCallback();
    return () => {
      cancelled = true;
    };
  }, [navigate, searchParams, t]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="tile w-full max-w-sm space-y-5 px-7 py-8 text-center">
          <p className="rounded-xl bg-destructive-soft px-4 py-3 text-sm text-destructive" role="alert">
            {error}
          </p>
          <a href={`${getBasePath()}/login?local=1`} className="block text-sm underline">{t('login.local', 'Local sign-in')}</a>
          <Button asChild variant="secondary">
            <a href={`${getBasePath()}/login`}>{t('oauth.backToLogin', 'Back to login')}</a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3" role="status">
        <Loader2 className="h-7 w-7 animate-spin text-brand-text" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">{t('oauth.processing', 'Completing sign in...')}</p>
      </div>
    </div>
  );
}

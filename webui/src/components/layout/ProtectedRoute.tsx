/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import { refreshAccessToken } from '@/services/api';
import { useEffect, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const authenticated = useAuthStore((s) => s.isAuthenticated());
  const location = useLocation();
  const recover = useAuthStore(s=>s.recoverEmployee);
  useEffect(()=>{
    if (!authenticated) return;
    const check = () => {
      const s = useAuthStore.getState();
      if (document.visibilityState!=='visible' || !['tf-mailnora', 'tf-stalwart'].includes(s.clientId ?? '')) return;
      if (!s.refreshToken && s.tokenExpiresAt!==null && s.tokenExpiresAt<=Date.now()) s.expireSession(true);
      if (s.refreshToken && s.isTokenExpiringSoon())
        void refreshAccessToken().catch(()=>{ /* Retry on the next request or focus. */ });
    };
    window.addEventListener('online',check);
    document.addEventListener('visibilitychange',check);
    const timer = window.setInterval(check,20000);
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('online',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[authenticated]);
  // Only a new visit should auto-start portal SSO. When this mounted route
  // loses its session, forwarding the old path would immediately log back in.
  const signedInOnEntry = useRef(authenticated);
  if (!authenticated) {
    const originalPath = location.pathname + location.search;
    return <Navigate to="/login" replace state={recover ? {from: location.pathname, recover:true} : signedInOnEntry.current ? null : { from: originalPath }} />;
  }
  return <>{children}</>;
}

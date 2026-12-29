/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import { lazy, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import './i18n';
import './index.css';
import App from './App';
import Enterprise from './pages/Enterprise';
import LoginPage from './pages/LoginPage';
import OAuthCallback from './pages/OAuthCallback';
import NotFound from './pages/NotFound';
import { AdminPanel } from './pages/AdminPanel.lazy';
import { ProtectedRoute } from './components/layout/ProtectedRoute';
import { getBasePath } from './lib/basePath';
import { applyAccessTokenOverride } from './stores/authStore';
import { QueryProvider } from './data/QueryProvider';
import { bindQueryClientToAuth, queryClient } from './data/queryClient';

applyAccessTokenOverride();
bindQueryClientToAuth(queryClient);

const basePath = getBasePath();

const Signatures=lazy(()=>import('./pages/Signatures'));
const Workspace = lazy(() => import('./pages/Workspace'));
const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <App />,
      errorElement: <NotFound />,
      children: [
        ...(basePath==='/admin'?[{path:'signatures',element:<ProtectedRoute><Signatures/></ProtectedRoute>}]:[]),
        { path: 'enterprise', element: <ProtectedRoute><Enterprise /></ProtectedRoute> },
        { path: 'login', element: <LoginPage /> },
        { path: 'oauth/callback', element: <OAuthCallback /> },
        {
          path: ':section/*',
          element: (
            <ProtectedRoute>
              <AdminPanel />
            </ProtectedRoute>
          ),
        },
        {
          index: true,
          element: (
            <ProtectedRoute>
              {basePath === '/account' ? <Workspace /> : <AdminPanel />}
            </ProtectedRoute>
          ),
        },
      ],
    },
  ],
  { basename: basePath },
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryProvider>
  </StrictMode>,
);

'use client';

import * as React from 'react';
import { DashboardLinkProvider } from '@kitstak/ui/dashboard';
import { ThemeHandoff } from '@kitstak/ui/theme-handoff';
import { appOriginsFromEnv } from '@kitstak/ui/app-urls';
import { QueryProvider } from '@/lib/query-client';
import { Toaster } from '@/components/ui/toaster';
import { DashboardNextLink } from './dashboard-link';

/** Sibling-app origins for the cross-app theme handoff; production builds never fall back to localhost (F-70). */
const ORIGINS = appOriginsFromEnv();
const SIBLING_APP_URLS = [
  ORIGINS.portal,
  ORIGINS.crm,
  ORIGINS.projects,
  ORIGINS.pulse,
  ORIGINS.crew,
  ORIGINS.ledger,
];

/** Client providers mounted once in the root layout: TanStack Query, dashboard links (next/link) and the toast stack. */
export function AppProviders({ children }: { readonly children: React.ReactNode }) {
  return (
    <QueryProvider>
      {/* Carries the stored theme on links into Portal/CRM (stores are per origin). */}
      <ThemeHandoff appUrls={SIBLING_APP_URLS} />
      <DashboardLinkProvider component={DashboardNextLink}>{children}</DashboardLinkProvider>
      <Toaster />
    </QueryProvider>
  );
}

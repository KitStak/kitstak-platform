import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PageSkeleton } from '@/components/layout/shell-skeleton';
import { CompanyPage } from '@/components/admin/company/company-page';
import { getAppDb } from '@/server/api/db';
import { getAuthContext } from '@/server/auth/context';
import { requirePagePermission } from '@/server/auth/permissions';
import { mayExportEverything } from '@/server/exports/everything/access';

export const metadata: Metadata = { title: 'Company settings' };

async function Guard() {
  await requirePagePermission('settings.company_settings.view', '/settings/company');
  // The same rule as the download route, so the link shows only to people the route lets through.
  const auth = await getAuthContext();
  const canExportEverything = auth ? await mayExportEverything(await getAppDb(), auth) : false;
  return <CompanyPage canExportEverything={canExportEverything} />;
}

export default function Page() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Guard />
    </Suspense>
  );
}

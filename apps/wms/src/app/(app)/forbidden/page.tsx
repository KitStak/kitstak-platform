import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ShieldAlert } from 'lucide-react';
import { routeLabelFromParam } from '@/config/route-registry';
import { GoBackButton } from '@/components/layout/go-back-button';
import { deniedPath, HomeLink } from '@/components/layout/status-screen';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';

export const metadata: Metadata = { title: 'Access denied' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function ForbiddenBody({ searchParams }: { readonly searchParams: SearchParams }) {
  const from = (await searchParams).from;
  const label = routeLabelFromParam(from);
  const path = deniedPath(from);
  return (
    <ForbiddenScreen
      icon={<ShieldAlert aria-hidden />}
      title={path ? `You don't have access to ${path}` : "You don't have access to this page"}
      actions={
        <>
          <GoBackButton />
          <HomeLink />
        </>
      }
    >
      <>
        {label ? (
          <>
            Your role does not include permission to view{' '}
            <span className="font-semibold text-body">{label}</span>.
          </>
        ) : (
          'Your role does not include permission to view this page.'
        )}{' '}
        Ask an administrator to update your role in Settings › Roles.
      </>
    </ForbiddenScreen>
  );
}

export default function ForbiddenPage({ searchParams }: { readonly searchParams: SearchParams }) {
  return (
    <Suspense fallback={null}>
      <ForbiddenBody searchParams={searchParams} />
    </Suspense>
  );
}

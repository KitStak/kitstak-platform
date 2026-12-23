'use client';

import { ShieldAlert } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { routeLabelFromParam } from '@/config/route-registry';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { GoBackButton } from './go-back-button';
import { deniedPath, HomeLink } from './status-screen';

/** "You don't have access to …", with the page named by `?from=`. */
export function ForbiddenFromUrl() {
  const from = useSearchParams().get('from') ?? undefined;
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

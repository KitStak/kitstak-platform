/** Shown (server-rendered) when a non-admin opens an admin URL. The attempt is audited. */
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';

export function AdminForbidden({
  orgSlug,
  roleLabel,
}: {
  readonly orgSlug: string;
  readonly roleLabel: string;
}) {
  return (
    <ForbiddenScreen
      testId="admin-forbidden"
      title="Admins only"
      icon={<ShieldAlert aria-hidden />}
      actions={
        <>
          <Link
            href={`/${orgSlug}`}
            className="inline-flex h-8 items-center rounded-sm bg-primary px-3 text-base font-medium text-primary-fg shadow-xs transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:bg-primary-active"
          >
            Go home
          </Link>
          <Link
            href={`/${orgSlug}/settings/profile`}
            className="inline-flex h-8 items-center rounded-sm border border-border-input bg-panel px-3 text-base font-medium text-fg transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:bg-pressed"
          >
            My profile
          </Link>
        </>
      }
    >
      Settings are for organization owners and admins. You’re signed in as a{' '}
      <strong className="font-semibold text-fg">{roleLabel}</strong>. Ask an admin if you need access.
    </ForbiddenScreen>
  );
}

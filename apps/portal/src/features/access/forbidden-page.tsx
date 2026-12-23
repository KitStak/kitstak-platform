import { ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { LinkButton } from '@/components/ui';

/** The 403 screen every KitStak app shows, for an organization settings page the role does not include. */
export function ForbiddenPage() {
  return (
    <ForbiddenScreen
      testId="page-forbidden"
      title="You don’t have access to this page"
      icon={<ShieldAlert aria-hidden />}
      actions={
        <>
          <LinkButton href="/">Back to my apps</LinkButton>
          <LinkButton href="/settings/organization" variant="secondary">
            Organization settings
          </LinkButton>
        </>
      }
    >
      Your role in this organization does not include it. Ask an owner or admin of your organization if you
      need access.
    </ForbiddenScreen>
  );
}

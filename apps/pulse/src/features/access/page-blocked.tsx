import { ClipboardPen, ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { ButtonLink } from '@/components/pulse/button-link';
import { PULSE_ROLE_LABELS, canPulse, type PulseRole } from '@/lib/permissions';
import { routes } from '@/lib/routes';

/** Shown when a person opens a page their Pulse role does not include (for example a supervisor on Profit). */
export function PageBlocked({ title, role }: { readonly title: string; readonly role: PulseRole }) {
  const canLog = canPulse(role, 'production:log');
  return (
    <ForbiddenScreen
      testId="page-blocked"
      title="This page is not part of your role"
      icon={<ShieldAlert aria-hidden />}
      actions={
        canLog ? (
          <ButtonLink href={routes.log()} variant="secondary" icon={<ClipboardPen aria-hidden />}>
            Go to Log work
          </ButtonLink>
        ) : (
          <ButtonLink href={routes.jobs()}>Go to Jobs</ButtonLink>
        )
      }
    >
      Your Pulse role is {PULSE_ROLE_LABELS[role]}, and {title} is not part of it. Ask an admin of your
      workspace if you need it.
    </ForbiddenScreen>
  );
}

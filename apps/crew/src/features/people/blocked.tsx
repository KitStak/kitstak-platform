import 'server-only';
import { ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { ButtonLink } from '@/components/crew/button-link';
import { landingPath } from '@/lib/nav';
import { CREW_ROLE_LABELS, type CrewRole } from '@/lib/permissions';

/** A page the role does not include says so, on the 403 screen every KitStak app shows. */
export function BlockedPage({ title, role }: { readonly title: string; readonly role: CrewRole }) {
  return (
    <ForbiddenScreen
      testId="page-blocked"
      title="This page is not part of your role"
      icon={<ShieldAlert aria-hidden />}
      actions={<ButtonLink href={landingPath(role)}>Go to Crew home</ButtonLink>}
    >
      Your Crew role is {CREW_ROLE_LABELS[role]}, and {title} is not part of it. Ask an admin of your
      workspace if you need it.
    </ForbiddenScreen>
  );
}

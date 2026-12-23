import { ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { ButtonLink } from '@/components/ledger/button-link';
import { LEDGER_ROLE_LABELS, landingPath, type LedgerRole } from '@/lib/permissions';

/** Shown when a person opens a page their Ledger role does not include (for example a submitter on Invoices). */
export function PageBlocked({ title, role }: { readonly title: string; readonly role: LedgerRole }) {
  return (
    <ForbiddenScreen
      testId="page-blocked"
      title="This page is not part of your role"
      icon={<ShieldAlert aria-hidden />}
      actions={<ButtonLink href={landingPath(role)}>Go to my start page</ButtonLink>}
    >
      Your Ledger role is {LEDGER_ROLE_LABELS[role]}, and {title} is not part of it. Money pages open only for
      people who were given that right. Ask an admin of your workspace if you need it.
    </ForbiddenScreen>
  );
}

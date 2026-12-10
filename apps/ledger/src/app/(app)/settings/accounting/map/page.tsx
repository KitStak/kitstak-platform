import type { Metadata } from 'next';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { MappingWizard } from '@/features/sync/mapping-wizard';
import { mappingWizard, type WizardData } from '@/server/domain/sync-mapping';
import { isDomainError } from '@/server/errors';
import { isSyncError } from '@/server/sync/errors';
import { ledgerPage } from '@/server/page';

export const metadata: Metadata = { title: 'Match accounts' };

/** The mapping wizard (docs/ledger/SPEC.md 8.2). Reads the QuickBooks company's lists live. */
export default async function MatchAccountsPage() {
  const page = await ledgerPage('/settings/accounting/map', 'settings');
  if (page.locked) return null;
  if (page.blocked || !page.can('sync:manage'))
    return <PageBlocked title="Match accounts" role={page.access.role} />;
  let data: WizardData | null = null;
  let problem: string | null = null;
  try {
    data = await mappingWizard(page.ctx);
  } catch (error) {
    if (!isDomainError(error) && !isSyncError(error)) throw error;
    problem = error.message;
  }
  return (
    <Page
      title="Match accounts"
      subtitle="Tell Ledger where each amount goes in QuickBooks. You can come back and change this any time."
      actions={
        <ButtonLink href="/settings/accounting" variant="secondary">
          Back to Accounting tool
        </ButtonLink>
      }
    >
      {data ? (
        <MappingWizard data={data} />
      ) : (
        <EmptyState
          title="QuickBooks is not ready"
          description={problem ?? 'Connect QuickBooks first.'}
          illustration="workspace"
          actions={<ButtonLink href="/settings/accounting">Open Accounting tool</ButtonLink>}
        />
      )}
    </Page>
  );
}

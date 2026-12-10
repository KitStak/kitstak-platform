import type { Metadata } from 'next';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { PageBlocked } from '@/features/access/page-blocked';
import { AccountingView } from '@/features/sync/accounting-view';
import { accountingPage } from '@/server/domain/sync-reads';
import { ledgerPage } from '@/server/page';

export const metadata: Metadata = { title: 'Accounting tool' };

const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value.slice(0, 300) : undefined;

/** Settings, Accounting tool (docs/ledger/SPEC.md 6, 8): QuickBooks Online connect, matching, status, problems, send again, the totals check. */
export default async function AccountingToolPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = await ledgerPage('/settings/accounting', 'settings');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Accounting tool" role={page.access.role} />;
  const data = await accountingPage(page.ctx);
  const month = one(params.month);
  return (
    <Page
      title="Accounting tool"
      subtitle="Send every posted entry to QuickBooks Online. Ledger keeps its own books either way."
      actions={
        <ButtonLink href="/settings" variant="secondary">
          All settings
        </ButtonLink>
      }
    >
      <AccountingView
        page={data}
        canManage={page.can('sync:manage')}
        canCheck={page.can('sync:manage') || page.can('period:close')}
        isOwner={page.access.role === 'owner'}
        flash={{
          connected: one(params.connected),
          error: one(params.error),
          different: one(params.different),
        }}
        focusMonth={month && /^\d{4}-\d{2}$/.test(month) ? month : null}
      />
    </Page>
  );
}

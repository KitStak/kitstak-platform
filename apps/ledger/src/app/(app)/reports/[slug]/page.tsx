import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { REPORTS } from '@/features/routes/catalog';
import { ledgerPage } from '@/server/page';
import { TrialBalancePage } from '@/features/reports/trial-balance';
import { ArAgingReport, CustomerStatementReport } from '@/features/reports/collections-reports';
import { ApAgingReport } from '@/features/reports/ap-aging-report';
import { UnmatchedBankReport } from '@/features/reports/bank-reports';
import { BalanceSheetPage, ClosePackPage, ProfitAndLossPage } from '@/features/reports/financial-reports';

export const metadata: Metadata = { title: 'Report' };

export default async function RoutePage({ params, searchParams }: { readonly params: Promise<{ readonly slug: string }>; readonly searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const report = REPORTS.find((entry) => entry.slug === slug);
  if (!report) notFound();
  const page = await ledgerPage(`/reports/${slug}`, 'reports');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title={report.title} role={page.access.role} />;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  if (slug === 'profit-and-loss') return <ProfitAndLossPage page={page} period={one(query.period)} month={one(query.month)} compare={one(query.compare)} />;
  if (slug === 'balance-sheet') return <BalanceSheetPage page={page} asOf={one(query.asOf)} />;
  if (slug === 'close-pack') return <ClosePackPage page={page} month={one(query.month)} />;
  if (slug === 'trial-balance') return <TrialBalancePage page={page} asOf={one(query.asOf)} />;
  if (slug === 'ar-aging') return <ArAgingReport page={page} asOf={one(query.asOf)} view={one(query.view)} />;
  if (slug === 'ap-aging') return <ApAgingReport page={page} asOf={one(query.asOf)} view={one(query.view)} />;
  if (slug === 'unmatched-bank') return <UnmatchedBankReport page={page} asOf={one(query.asOf)} />;
  if (slug === 'customer-statement') return <CustomerStatementReport page={page} customer={one(query.customer)} asOf={one(query.asOf)} />;
  return (
    <Page
      title={report.title}
      subtitle={report.description}
      actions={
        <ButtonLink href="/reports" variant="secondary">
          All reports
        </ButtonLink>
      }
    >
      <EmptyState title="No numbers yet" description="This report reads the same books as every screen. It fills in once invoices are sent, bills approved or a statement brought in." illustration="board" />
    </Page>
  );
}

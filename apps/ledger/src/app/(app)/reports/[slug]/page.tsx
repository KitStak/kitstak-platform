import { vendor1099Access } from '@/server/domain/report-reads';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageBlocked } from '@/features/access/page-blocked';
import { REPORTS } from '@/features/routes/catalog';
import { ledgerPage } from '@/server/page';
import { TrialBalancePage } from '@/features/reports/trial-balance';
import { ArAgingReport, CustomerStatementReport } from '@/features/reports/collections-reports';
import { ApAgingReport } from '@/features/reports/ap-aging-report';
import { UnmatchedBankReport } from '@/features/reports/bank-reports';
import { BalanceSheetPage, ClosePackPage, ProfitAndLossPage } from '@/features/reports/financial-reports';
import { OverheadReportPage } from '@/features/reports/overhead-report';
import {
  AuditLogPage,
  CashPage,
  EarnedVsBilledPage,
  GeneralLedgerPage,
  SalesTaxPage,
  Vendor1099Page,
} from '@/features/reports/more-reports';

export const metadata: Metadata = { title: 'Report' };

export default async function RoutePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const report = REPORTS.find((entry) => entry.slug === slug);
  if (!report) notFound();
  const page = await ledgerPage(`/reports/${slug}`, 'reports');
  if (page.locked) return null;
  if (page.blocked || (slug === 'vendor-1099' && !(await vendor1099Access(page.ctx)).allow))
    return <PageBlocked title={report.title} role={page.access.role} />;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  if (slug === 'profit-and-loss')
    return (
      <ProfitAndLossPage
        page={page}
        period={one(query.period)}
        month={one(query.month)}
        compare={one(query.compare)}
      />
    );
  if (slug === 'balance-sheet') return <BalanceSheetPage page={page} asOf={one(query.asOf)} />;
  if (slug === 'close-pack') return <ClosePackPage page={page} month={one(query.month)} />;
  if (slug === 'trial-balance') return <TrialBalancePage page={page} asOf={one(query.asOf)} />;
  if (slug === 'ar-aging') return <ArAgingReport page={page} asOf={one(query.asOf)} view={one(query.view)} />;
  if (slug === 'ap-aging') return <ApAgingReport page={page} asOf={one(query.asOf)} view={one(query.view)} />;
  if (slug === 'unmatched-bank') return <UnmatchedBankReport page={page} asOf={one(query.asOf)} />;
  if (slug === 'customer-statement')
    return <CustomerStatementReport page={page} customer={one(query.customer)} asOf={one(query.asOf)} />;
  const flat = Object.fromEntries(Object.entries(query).map(([key, value]) => [key, one(value)]));
  if (slug === 'general-ledger') return <GeneralLedgerPage page={page} query={flat} />;
  if (slug === 'sales-tax') return <SalesTaxPage page={page} query={flat} />;
  if (slug === 'vendor-1099') return <Vendor1099Page page={page} query={flat} />;
  if (slug === 'cash') return <CashPage page={page} query={flat} />;
  if (slug === 'overhead') return <OverheadReportPage page={page} query={flat} />;
  if (slug === 'earned-vs-billed') return <EarnedVsBilledPage page={page} query={flat} />;
  if (slug === 'audit-log') return <AuditLogPage page={page} query={flat} />;
  notFound();
}

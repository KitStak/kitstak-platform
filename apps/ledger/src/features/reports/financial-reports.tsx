import 'server-only';
import Link from 'next/link';
import { CheckCircle2, Download, Lock, TriangleAlert } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { DownloadLink } from '@/components/ledger/download-link';
import {
  Badge,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { AsOfPicker } from '@/features/collections/as-of-picker';
import { bucketTitle } from '@/features/collections/aging-bar';
import type { AgingBucket } from '@/lib/calc/aging';
import { monthLabel } from '@/features/close/months';
import { balanceSheet, profitAndLoss } from '@/server/domain/financial-statements';
import { closePack } from '@/server/domain/close';
import { orgToday } from '@/server/domain/invoices';
import type { LedgerPage } from '@/server/page';
import { isMonth } from '@/lib/calc/close';
import { reversalDate } from '@/lib/calc/accrual';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { BalanceSheetTable, ProfitAndLossTable } from './statement-tables';
import { PeriodPicker, PrintButton } from './period-picker';

function Actions({
  page,
  csv,
  testId,
}: {
  readonly page: LedgerPage;
  readonly csv: string | null;
  readonly testId: string;
}) {
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      <ButtonLink href={routes.reports()} variant="secondary">
        All reports
      </ButtonLink>
      <PrintButton />
      {csv && page.can('export:run') ? (
        <DownloadLink href={csv} icon={<Download aria-hidden className="size-4" />} testId={testId}>
          CSV
        </DownloadLink>
      ) : null}
    </div>
  );
}

const periodWords = (from: string, to: string): string =>
  from === to ? monthLabel(from) : `${monthLabel(from)} to ${monthLabel(to)}`;

/** `/reports/profit-and-loss?period=month|quarter|year&month=YYYY-MM&compare=1` (SPEC 4.13). */
export async function ProfitAndLossPage({
  page,
  period,
  month,
  compare,
}: {
  readonly page: LedgerPage;
  readonly period?: string;
  readonly month?: string;
  readonly compare?: string;
}) {
  const today = await orgToday(page.ctx);
  const view = await profitAndLoss(page.ctx, {
    period: period ?? 'month',
    month: month && isMonth(month) ? month : null,
    compare: compare === '1',
  });
  const r = view.report;
  const empty = r.income.lines.length + r.costOfService.lines.length + r.expenses.lines.length === 0;
  const query = `period=${view.period}&month=${view.fromMonth}${view.compare ? '&compare=1' : ''}`;
  return (
    <Page
      title="Profit and loss"
      subtitle={`${periodWords(view.fromMonth, view.toMonth)}. Income less what it cost you. Work done but not billed yet counts once its month closes.`}
      actions={
        <Actions page={page} csv={`/api/v1/reports/profit-and-loss.csv?${query}`} testId="export-pl" />
      }
    >
      <div className="mb-4 print:hidden">
        <PeriodPicker
          period={view.period}
          month={view.fromMonth}
          compare={view.compare !== null}
          thisMonth={today.slice(0, 7)}
        />
      </div>
      {empty && !view.compare ? (
        <EmptyState
          title="No income or costs in this period"
          description="Profit and loss fills in from sent invoices, approved bills and expenses, and entries dated in the period."
          illustration="board"
        />
      ) : (
        <>
          <section className="mb-4 grid gap-3 sm:grid-cols-3" aria-label="Summary">
            <Fact label="Income" value={formatCents(r.income.totalCents)} />
            <Fact label="Gross profit" value={formatCents(r.grossProfitCents)} />
            <Fact
              label="Net profit"
              value={formatCents(r.netProfitCents)}
              tone={BigInt(r.netProfitCents) < BigInt(0) ? 'danger' : 'neutral'}
              testId="pl-net"
            />
          </section>
          <Panel>
            <ProfitAndLossTable
              report={r}
              compare={view.compare}
              labels={
                view.compare
                  ? [
                      periodWords(view.fromMonth, view.toMonth),
                      periodWords(view.compare.from.slice(0, 7), view.compare.to.slice(0, 7)),
                    ]
                  : undefined
              }
            />
          </Panel>
        </>
      )}
    </Page>
  );
}

function Fact({
  label,
  value,
  tone = 'neutral',
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'neutral' | 'danger';
  readonly testId?: string;
}) {
  return (
    <div className="rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs">
      <span className="block text-sm text-fg-secondary">{label}</span>
      <span
        className={`block text-xl font-semibold tabular-nums ${tone === 'danger' ? 'text-danger-text' : 'text-fg'}`}
        data-testid={testId}
      >
        {value}
      </span>
    </div>
  );
}

/** `/reports/balance-sheet?asOf=YYYY-MM-DD` (SPEC 4.13): what you own and owe, this year's profit in equity. */
export async function BalanceSheetPage({
  page,
  asOf,
}: {
  readonly page: LedgerPage;
  readonly asOf?: string;
}) {
  const today = await orgToday(page.ctx);
  const report = await balanceSheet(page.ctx, asOf && isIsoDate(asOf) ? asOf : null);
  const empty =
    report.assets.lines.length + report.liabilities.lines.length + report.equity.lines.length <= 1;
  return (
    <Page
      title="Balance sheet"
      subtitle={`As of ${formatIsoDate(report.asOf)}. What you own equals what you owe plus what is yours (equity, with this year's profit).`}
      actions={
        <Actions
          page={page}
          csv={`/api/v1/reports/balance-sheet.csv?asOf=${report.asOf}`}
          testId="export-bs"
        />
      }
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 print:hidden">
        <AsOfPicker path="/reports/balance-sheet" asOf={report.asOf} today={today} />
        <p
          className={`flex items-center gap-1.5 text-sm ${report.balanced ? 'text-success-text' : 'text-danger-text'}`}
          data-testid="bs-balanced"
        >
          {report.balanced ? (
            <CheckCircle2 aria-hidden className="size-4" />
          ) : (
            <TriangleAlert aria-hidden className="size-4" />
          )}
          {report.balanced
            ? 'Balanced to the cent.'
            : 'The two sides differ. Ask your accountant to look at the journal.'}
        </p>
      </div>
      {empty ? (
        <EmptyState
          title="Nothing on the balance sheet yet"
          description="It fills in from your opening balances, invoices, payments and bills dated on or before this date."
          illustration="board"
        />
      ) : (
        <>
          <section className="mb-4 grid gap-3 sm:grid-cols-3" aria-label="Summary">
            <Fact label="What you own" value={formatCents(report.assets.totalCents)} />
            <Fact label="What you owe" value={formatCents(report.liabilities.totalCents)} />
            <Fact label="Equity" value={formatCents(report.equity.totalCents)} />
          </section>
          <Panel>
            <BalanceSheetTable report={report} />
          </Panel>
        </>
      )}
    </Page>
  );
}

/** `/reports/close-pack?month=YYYY-MM` (SPEC 4.13): the saved snapshot of a closed month. */
export async function ClosePackPage({ page, month }: { readonly page: LedgerPage; readonly month?: string }) {
  const pack = await closePack(page.ctx, month ?? null);
  if (!pack.view) {
    return (
      <Page
        title="Close pack"
        subtitle="The reports a month closed on, saved so they never change."
        actions={<Actions page={page} csv={null} testId="export-close-pack" />}
      >
        <EmptyState
          title="No closed months yet"
          description="When you close a month, Ledger saves its trial balance, profit and loss, balance sheet and aging here, exactly as they stood."
          illustration="board"
          actions={<ButtonLink href={routes.close()}>Go to Close</ButtonLink>}
        />
      </Page>
    );
  }
  const view = pack.view;
  const snap = view.snapshot!;
  return (
    <Page
      title={`Close pack, ${view.label}`}
      subtitle={`Saved when ${view.label} closed${view.closedAt ? ` on ${formatIsoDate(view.closedAt.slice(0, 10))}` : ''}${view.closedBy ? ` by ${view.closedBy}` : ''}. These figures never change.`}
      actions={<Actions page={page} csv={null} testId="export-close-pack" />}
      tabs={
        pack.closedMonths.length > 1 ? (
          <nav aria-label="Closed months" className="flex gap-1 overflow-x-auto px-6 print:hidden">
            {pack.closedMonths.slice(0, 12).map((closed) => (
              <Link
                key={closed}
                href={`/reports/close-pack?month=${closed}`}
                aria-current={closed === view.month ? 'page' : undefined}
                className="shrink-0 border-b-2 border-transparent px-2 py-2 text-sm font-medium text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
              >
                {monthLabel(closed)}
              </Link>
            ))}
          </nav>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5" data-testid="close-pack">
        <p
          className={`flex items-center gap-1.5 text-sm ${pack.stillMatches ? 'text-success-text' : 'text-warning-text'}`}
          data-testid="close-pack-matches"
        >
          {pack.stillMatches ? (
            <Lock aria-hidden className="size-4" />
          ) : (
            <TriangleAlert aria-hidden className="size-4" />
          )}
          {pack.stillMatches
            ? `The books today, read as of ${formatIsoDate(snap.asOf)}, still match this pack to the cent.`
            : 'The books today differ from this pack. Look at the audit log for changes dated in the month.'}
        </p>
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="Profit and loss">
            <ProfitAndLossTable report={snap.profitAndLoss} testId="pack-pl" />
          </Panel>
          <Panel title={`Balance sheet, ${formatIsoDate(snap.asOf)}`}>
            <BalanceSheetTable report={snap.balanceSheet} testId="pack-bs" />
          </Panel>
        </div>
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="Money owed to you by age">
            <AgingFacts
              totals={snap.arAging.totals}
              total={snap.arAging.totalCents}
              extra={[
                ['In dispute', snap.arAging.inDisputeCents],
                ['Customer credits', snap.arAging.creditsCents],
              ]}
            />
          </Panel>
          <Panel title="Bills to pay by age">
            <AgingFacts
              totals={snap.apAging.totals}
              total={snap.apAging.totalCents}
              extra={[['Vendor credits', snap.apAging.creditsCents]]}
            />
          </Panel>
        </div>
        <Panel title="Trial balance" bodyClassName="p-0">
          <Table aria-label="Trial balance at close">
            <TableHead>
              <tr>
                <TableHeaderCell>Account</TableHeaderCell>
                <TableHeaderCell numeric>Debit</TableHeaderCell>
                <TableHeaderCell numeric>Credit</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {snap.trialBalance.rows.map((row) => (
                <TableRow key={row.accountId}>
                  <TableCell>
                    <span className="tabular-nums text-fg-muted">{row.number}</span> {row.name}
                  </TableCell>
                  <TableCell numeric>{row.debitCents === '0' ? '' : formatCents(row.debitCents)}</TableCell>
                  <TableCell numeric>{row.creditCents === '0' ? '' : formatCents(row.creditCents)}</TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell className="font-semibold">
                  Total{' '}
                  {snap.trialBalance.balanced ? (
                    <Badge tone="success">Balanced</Badge>
                  ) : (
                    <Badge tone="danger">Does not balance</Badge>
                  )}
                </TableCell>
                <TableCell numeric className="font-semibold">
                  {formatCents(snap.trialBalance.totalDebitCents)}
                </TableCell>
                <TableCell numeric className="font-semibold">
                  {formatCents(snap.trialBalance.totalCreditCents)}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Panel>
        <Panel title="The checklist it closed with">
          <ul className="flex flex-col gap-2 text-sm">
            {view.steps.map((step) => (
              <li key={step.key} className="flex flex-wrap gap-x-2">
                <span className="font-medium text-fg">{step.title}:</span>
                <span className="text-fg-secondary">
                  {step.status === 'na'
                    ? 'Not needed'
                    : step.status === 'done'
                      ? 'Done'
                      : step.ticked
                        ? `Checked by ${step.ticked.name}`
                        : step.status}
                  {step.key === 'accrual' && view.postedAccrual
                    ? `, ${formatCents(view.postedAccrual.totalCents)} booked, reversed ${formatIsoDate(reversalDate(view.month))}`
                    : ''}
                </span>
              </li>
            ))}
            {view.tasks.map((task) => (
              <li key={task.id} className="flex flex-wrap gap-x-2">
                <span className="font-medium text-fg">{task.title}:</span>
                <span className="text-fg-secondary">
                  {task.doneAt ? `Done${task.doneByName ? ` by ${task.doneByName}` : ''}` : 'Open'}
                </span>
              </li>
            ))}
          </ul>
          <Link
            href={routes.closeMonth(view.month)}
            className="mt-3 inline-block text-sm font-medium text-fg-link hover:underline print:hidden"
          >
            Open {view.label} on Close
          </Link>
        </Panel>
      </div>
    </Page>
  );
}

function AgingFacts({
  totals,
  total,
  extra,
}: {
  readonly totals: Readonly<Record<string, string>>;
  readonly total: string;
  readonly extra: readonly (readonly [string, string])[];
}) {
  return (
    <dl className="divide-y divide-border-subtle text-sm">
      {Object.entries(totals).map(([bucket, cents]) => (
        <div key={bucket} className="flex justify-between gap-3 py-1.5">
          <dt className="text-fg-secondary">{bucketTitle(bucket as AgingBucket)}</dt>
          <dd className="tabular-nums text-fg">{formatCents(cents)}</dd>
        </div>
      ))}
      {extra.map(([label, cents]) => (
        <div key={label} className="flex justify-between gap-3 py-1.5">
          <dt className="text-fg-secondary">{label}</dt>
          <dd className="tabular-nums text-fg">{formatCents(cents)}</dd>
        </div>
      ))}
      <div className="flex justify-between gap-3 py-1.5 font-semibold">
        <dt className="text-fg">Total</dt>
        <dd className="tabular-nums text-fg">{formatCents(total)}</dd>
      </div>
    </dl>
  );
}

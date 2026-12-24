import 'server-only';
/**
 * `/reports/overhead` (docs/integration/OVERHEAD.md 4): the company cost categories by month, the
 * accounts behind them, the recurring bills still to come and how the numbers are found.
 */
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { DownloadLink } from '@/components/ledger/download-link';
import {
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { overheadReport, type OverheadLine } from '@/server/domain/overhead-report';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { PrintButton } from './period-picker';
import { ReportFilters } from './report-filters';

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const shortMonth = (month: string) => `${SHORT[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`;
const longMonth = (month: string) => `${LONG[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

function Grid({
  label,
  testId,
  lines,
  total,
  months,
  currentMonth,
  nameHeader,
}: {
  readonly label: string;
  readonly testId: string;
  readonly lines: readonly (OverheadLine & { readonly sub?: string })[];
  readonly total?: OverheadLine;
  readonly months: readonly string[];
  readonly currentMonth: string;
  readonly nameHeader: string;
}) {
  return (
    <Table aria-label={label} data-testid={testId}>
      <TableHead>
        <tr>
          <TableHeaderCell className="sticky left-0 bg-panel">{nameHeader}</TableHeaderCell>
          {months.map((month) => (
            <TableHeaderCell key={month} numeric className="whitespace-nowrap">
              {shortMonth(month)}
              {month === currentMonth ? <span className="block text-[11px] font-normal">so far</span> : null}
            </TableHeaderCell>
          ))}
          <TableHeaderCell numeric>Total</TableHeaderCell>
          <TableHeaderCell numeric className="whitespace-nowrap">
            3 month average
          </TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {lines.map((line) => (
          <TableRow key={line.key} data-testid={`${testId}-row`}>
            <TableCell className="sticky left-0 bg-panel whitespace-nowrap">
              <span className="font-medium text-fg">{line.label}</span>
              {line.sub ? <span className="block text-xs text-fg-muted">{line.sub}</span> : null}
            </TableCell>
            {line.byMonth.map((cents, index) => (
              <TableCell key={months[index]} numeric className={cents === '0' ? 'text-fg-muted' : undefined}>
                {formatCents(cents)}
              </TableCell>
            ))}
            <TableCell numeric className="font-medium">
              {formatCents(line.totalCents)}
            </TableCell>
            <TableCell numeric>{formatCents(line.averageCents)}</TableCell>
          </TableRow>
        ))}
        {total ? (
          <TableRow data-testid={`${testId}-total`} className="border-t-2 border-border-strong">
            <TableCell className="sticky left-0 bg-panel font-semibold">{total.label}</TableCell>
            {total.byMonth.map((cents, index) => (
              <TableCell key={months[index]} numeric className="font-semibold">
                {formatCents(cents)}
              </TableCell>
            ))}
            <TableCell numeric className="font-semibold">
              {formatCents(total.totalCents)}
            </TableCell>
            <TableCell numeric className="font-semibold">
              {formatCents(total.averageCents)}
            </TableCell>
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

export async function OverheadReportPage({
  page,
  query,
}: {
  readonly page: LedgerPage;
  readonly query: Readonly<Record<string, string | undefined>>;
}) {
  const report = await overheadReport(page.ctx, { through: query.through });
  const csv = `/api/v1/reports/overhead.csv?through=${encodeURIComponent(report.through)}`;
  const oldest = report.months[report.months.length - 1]!;
  const averageWords =
    report.averageMonths.length === 0
      ? 'There is no full month in view yet, so the average is zero.'
      : `The average is of ${report.averageMonths.map(longMonth).join(', ')}: the newest full months, so a month still running never pulls it down.`;
  return (
    <Page
      title="Overhead"
      subtitle={`What it costs to keep the doors open, ${longMonth(oldest)} to ${longMonth(report.through)}.`}
      actions={
        <div className="flex flex-wrap gap-2 print:hidden">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          <PrintButton />
          {page.can('export:run') ? (
            <DownloadLink
              href={csv}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-overhead"
            >
              CSV
            </DownloadLink>
          ) : null}
        </div>
      }
    >
      <ReportFilters
        path="/reports/overhead"
        filters={[
          {
            kind: 'select',
            key: 'through',
            label: 'Through',
            value: report.through,
            options: report.throughChoices.map((month) => ({ value: month, label: longMonth(month) })),
          },
        ]}
      />
      <div className="flex flex-col gap-4">
        <Panel title="By category" bodyClassName="p-0">
          <Grid
            label="Overhead by category and month"
            testId="overhead-categories"
            lines={report.categories}
            total={report.total}
            months={report.months}
            currentMonth={report.currentMonth}
            nameHeader="Category"
          />
          <p className="border-t border-border-subtle px-4 py-3 text-sm text-fg-secondary">{averageWords}</p>
        </Panel>
        <Panel title="By account" bodyClassName="p-0">
          {report.accounts.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="No account is in an overhead category yet"
                description="Open Settings, Chart of accounts, and give each rent, utilities, insurance or office salaries account its category."
                illustration="workspace"
                actions={<ButtonLink href="/settings/accounts">Chart of accounts</ButtonLink>}
              />
            </div>
          ) : (
            <Grid
              label="Overhead by account and month"
              testId="overhead-accounts"
              lines={report.accounts.map((line) => ({
                ...line,
                label: `${line.number} ${line.label}`,
                sub: line.archived ? `${line.category}, archived` : line.category,
              }))}
              months={report.months}
              currentMonth={report.currentMonth}
              nameHeader="Account"
            />
          )}
        </Panel>
        <Panel title="Recurring bills still to come" bodyClassName="p-0">
          {report.recurring === null ? (
            <p className="p-4 text-sm text-fg-secondary">
              Your Ledger role does not include recurring bills.
            </p>
          ) : report.recurring.length === 0 ? (
            <p className="p-4 text-sm text-fg-secondary">
              No recurring bills. Add the rent or insurance on{' '}
              <Link href={routes.recurringBills()} className="underline">
                Recurring bills
              </Link>{' '}
              and each run makes a draft bill for someone to check and approve.
            </p>
          ) : (
            <>
              <Table aria-label="Recurring bills" data-testid="overhead-recurring">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Name</TableHeaderCell>
                    <TableHeaderCell className="max-md:hidden">How often</TableHeaderCell>
                    <TableHeaderCell>Next run</TableHeaderCell>
                    <TableHeaderCell numeric>Each time</TableHeaderCell>
                    <TableHeaderCell numeric>A month</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {report.recurring.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <Link
                          href={routes.recurringBill(row.id)}
                          className="font-medium text-fg hover:underline"
                        >
                          {row.name}
                        </Link>
                        <span className="block text-xs text-fg-muted">
                          {row.vendorName}
                          {row.categories.length > 0 ? `, ${row.categories.join(', ')}` : ''}
                        </span>
                      </TableCell>
                      <TableCell className="max-md:hidden">{row.cadence}</TableCell>
                      <TableCell className="tabular-nums">{formatIsoDate(row.nextRunDate)}</TableCell>
                      <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                      <TableCell numeric>{formatCents(row.monthlyCents)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="border-t border-border-subtle px-4 py-3 text-sm font-medium text-fg tabular-nums">
                About {formatCents(report.recurringMonthlyCents)} a month. A weekly bill counts 52 runs a
                year, a quarterly one a third of a run.
              </p>
            </>
          )}
        </Panel>
        <Panel title="How we got this">
          <div className="flex flex-col gap-2 text-sm text-fg-secondary" data-testid="overhead-how">
            <p>
              Overhead is every posted line on an expense account that is in a company cost category: rent,
              utilities, equipment, salaried staff, insurance or other. Bills, expenses, journal entries and
              payroll runs all count, net of any credit, by the month they are booked in, the same way the
              profit and loss counts them. Sample entries are left out.
            </p>
            <p>
              {report.accounts.length === 0
                ? 'No account counts yet.'
                : `The accounts that count: ${report.accounts.map((line) => `${line.number} ${line.label} (${line.category})`).join('; ')}.`}
            </p>
            <p>
              To put an account in a category, open{' '}
              <Link href="/settings/accounts" className="underline">
                Settings, Chart of accounts
              </Link>
              , edit the account and pick its Pulse cost category. Accounts in a job category like freight or
              supplies stay out: Pulse counts them against the job.
            </p>
          </div>
        </Panel>
      </div>
    </Page>
  );
}

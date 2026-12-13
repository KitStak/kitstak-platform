import 'server-only';
/**
 * The Phase 10 report screens (SPEC 4.13): general ledger detail, sales tax collected, vendor
 * totals for 1099, cash in and out, earned vs billed and the audit log. Each keeps its filters in
 * the address, prints, and downloads the same figures as CSV.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Download } from 'lucide-react';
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
import {
  auditLog,
  cashInOut,
  earnedVsBilled,
  generalLedger,
  salesTax,
  vendor1099,
  AUDIT_AREAS,
} from '@/server/domain/report-reads';
import { orgToday } from '@/server/domain/invoices';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { PrintButton } from './period-picker';
import { ReportFilters } from './report-filters';
import { AuditRows } from './audit-rows';

type Query = Readonly<Record<string, string | undefined>>;

const MONTHS = [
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
const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

function csvHref(file: string, params: Readonly<Record<string, string | null | undefined>>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return `/api/v1/reports/${file}${text ? `?${text}` : ''}`;
}

function Actions({
  page,
  csv,
  slug,
}: {
  readonly page: LedgerPage;
  readonly csv: string;
  readonly slug: string;
}) {
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      <ButtonLink href={routes.reports()} variant="secondary">
        All reports
      </ButtonLink>
      <PrintButton />
      {page.can('export:run') ? (
        <DownloadLink href={csv} icon={<Download aria-hidden className="size-4" />} testId={`export-${slug}`}>
          CSV
        </DownloadLink>
      ) : null}
    </div>
  );
}

function yearOptions(current: number): { value: string; label: string }[] {
  return Array.from({ length: 6 }, (_, index) => String(current - index)).map((year) => ({
    value: year,
    label: year,
  }));
}

function Total({ children }: { readonly children: ReactNode }) {
  return (
    <p className="border-t border-border-subtle px-4 py-3 text-sm font-medium text-fg tabular-nums">
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------ general ledger */

export async function GeneralLedgerPage({
  page,
  query,
}: {
  readonly page: LedgerPage;
  readonly query: Query;
}) {
  const [report, today] = await Promise.all([
    generalLedger(page.ctx, { from: query.from, to: query.to, account: query.account }),
    orgToday(page.ctx),
  ]);
  return (
    <Page
      title="General ledger detail"
      subtitle={`Every line behind each account from ${formatIsoDate(report.from)} to ${formatIsoDate(report.to)}.`}
      actions={
        <Actions
          page={page}
          slug="general-ledger"
          csv={csvHref('general-ledger.csv', { from: report.from, to: report.to, account: report.accountId })}
        />
      }
    >
      <ReportFilters
        path="/reports/general-ledger"
        filters={[
          { kind: 'date', key: 'from', label: 'From', value: report.from, max: today },
          { kind: 'date', key: 'to', label: 'To', value: report.to, max: today },
          {
            kind: 'search',
            key: 'account',
            label: 'Account',
            value: report.accountId,
            placeholder: 'Every account',
            options: report.choices.map((choice) => ({ value: choice.id, label: choice.label })),
          },
        ]}
      />
      {report.accounts.length === 0 ? (
        <EmptyState
          title="No lines in these dates"
          description="Pick wider dates or another account. Lines appear once invoices are sent, bills approved or entries posted."
          illustration="board"
        />
      ) : (
        <div className="flex flex-col gap-4" data-testid="general-ledger">
          {report.truncated ? (
            <p className="text-sm text-fg-secondary">
              This view shows the first 5,000 lines. Pick fewer dates or one account to see the rest, or
              download the CSV.
            </p>
          ) : null}
          {report.accounts.map((account) => (
            <Panel key={account.accountId} title={`${account.number} ${account.name}`} bodyClassName="p-0">
              <Table aria-label={`Lines of ${account.name}`}>
                <TableHead>
                  <tr>
                    <TableHeaderCell>Date</TableHeaderCell>
                    <TableHeaderCell>Entry</TableHeaderCell>
                    <TableHeaderCell className="max-md:hidden">Memo</TableHeaderCell>
                    <TableHeaderCell numeric>Debit</TableHeaderCell>
                    <TableHeaderCell numeric>Credit</TableHeaderCell>
                    <TableHeaderCell numeric className="max-sm:hidden">
                      Balance
                    </TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  <TableRow>
                    <TableCell colSpan={6} className="text-fg-secondary">
                      Balance before {formatIsoDate(report.from)}:{' '}
                      <span className="tabular-nums">{formatCents(account.openingCents)}</span>
                    </TableCell>
                  </TableRow>
                  {account.lines.map((line, index) => (
                    <TableRow key={`${line.entryId}-${index}`}>
                      <TableCell className="whitespace-nowrap">{formatIsoDate(line.date)}</TableCell>
                      <TableCell>
                        {line.entryNumber ? (
                          <Link
                            href={`/journal/${encodeURIComponent(line.entryNumber)}`}
                            className="font-mono text-fg hover:underline"
                          >
                            {line.entryNumber}
                          </Link>
                        ) : (
                          <span className="text-fg-muted">Entry</span>
                        )}
                        {line.party ? (
                          <span className="block text-xs text-fg-muted">{line.party}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-md:hidden">{line.memo ?? ''}</TableCell>
                      <TableCell numeric>
                        {line.debitCents !== '0' ? formatCents(line.debitCents) : ''}
                      </TableCell>
                      <TableCell numeric>
                        {line.creditCents !== '0' ? formatCents(line.creditCents) : ''}
                      </TableCell>
                      <TableCell numeric className="max-sm:hidden">
                        {formatCents(line.balanceCents)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Total>
                Balance after {formatIsoDate(report.to)}: {formatCents(account.closingCents)} (debit side; a
                minus sign means a credit balance)
              </Total>
            </Panel>
          ))}
        </div>
      )}
    </Page>
  );
}

/* ------------------------------------------------------------------ sales tax */

export async function SalesTaxPage({ page, query }: { readonly page: LedgerPage; readonly query: Query }) {
  const report = await salesTax(page.ctx, { year: query.year });
  const thisYear = Number((await orgToday(page.ctx)).slice(0, 4));
  return (
    <Page
      title="Sales tax collected"
      subtitle={`By rate and month for ${report.year}. A credit note or a void takes tax back in its own month. Filing stays with your accountant.`}
      actions={
        <Actions page={page} slug="sales-tax" csv={csvHref('sales-tax.csv', { year: String(report.year) })} />
      }
    >
      <ReportFilters
        path="/reports/sales-tax"
        filters={[
          {
            kind: 'select',
            key: 'year',
            label: 'Year',
            value: String(report.year),
            options: yearOptions(Math.max(thisYear, report.year)),
          },
        ]}
      />
      {report.rows.length === 0 ? (
        <EmptyState
          title={`No sales tax in ${report.year}`}
          description="Tax shows here once an invoice with a taxed line is sent. Tax rates live in Settings."
          illustration="board"
          actions={<ButtonLink href="/settings/tax">Open tax rates</ButtonLink>}
        />
      ) : (
        <div className="flex flex-col gap-4" data-testid="sales-tax">
          {report.rows.map((row) => (
            <Panel
              key={row.rateId}
              title={`${row.name}, ${row.ratePct}%${row.agency ? `, for ${row.agency}` : ''}`}
              bodyClassName="p-0"
            >
              <Table aria-label={`Tax collected at ${row.name}`}>
                <TableHead>
                  <tr>
                    <TableHeaderCell>Month</TableHeaderCell>
                    <TableHeaderCell numeric>Taxed sales</TableHeaderCell>
                    <TableHeaderCell numeric>Tax collected</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {row.months
                    .filter((cell) => cell.collectedCents !== '0' || cell.taxableCents !== '0')
                    .map((cell) => (
                      <TableRow key={cell.month}>
                        <TableCell>{monthName(cell.month)}</TableCell>
                        <TableCell numeric>{formatCents(cell.taxableCents)}</TableCell>
                        <TableCell numeric>{formatCents(cell.collectedCents)}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
              <Total>
                Year: {formatCents(row.collectedCents)} collected on {formatCents(row.taxableCents)} of taxed
                sales
              </Total>
            </Panel>
          ))}
          <p className="text-base font-semibold text-fg tabular-nums" data-testid="sales-tax-total">
            All rates in {report.year}: {formatCents(report.totalCents)}
          </p>
        </div>
      )}
    </Page>
  );
}

/* ------------------------------------------------------------------ vendor 1099 */

export async function Vendor1099Page({ page, query }: { readonly page: LedgerPage; readonly query: Query }) {
  const report = await vendor1099(page.ctx, { year: query.year });
  const thisYear = Number((await orgToday(page.ctx)).slice(0, 4));
  return (
    <Page
      title="Vendor totals for 1099"
      subtitle={`What you paid in ${report.year} to each vendor marked Tracks 1099. US federal 1099-NEC threshold ${formatCents(report.threshold)} (${report.confirmed ? 'confirmed' : 'unconfirmed, check with your accountant'}). Source ${report.source}.`}
      actions={
        <Actions
          page={page}
          slug="vendor-1099"
          csv={csvHref('vendor-1099.csv', { year: String(report.year) })}
        />
      }
    >
      <ReportFilters
        path="/reports/vendor-1099"
        filters={[
          {
            kind: 'select',
            key: 'year',
            label: 'Calendar year',
            value: String(report.year),
            options: yearOptions(Math.max(thisYear, report.year)),
          },
        ]}
      />
      {report.rows.length === 0 ? (
        <EmptyState
          title="No vendors tracked for 1099"
          description="Turn on Tracks 1099 on a vendor's page, like a contractor or a landlord, and their payments add up here."
          illustration="workspace"
          actions={<ButtonLink href={routes.vendors()}>Open vendors</ButtonLink>}
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Vendor totals for 1099" data-testid="vendor-1099">
            <TableHead>
              <tr>
                <TableHeaderCell>Vendor</TableHeaderCell>
                <TableHeaderCell className="max-sm:hidden">W 9</TableHeaderCell>
                <TableHeaderCell numeric className="max-sm:hidden">
                  Payments
                </TableHeaderCell>
                <TableHeaderCell numeric>Paid</TableHeaderCell>
                <TableHeaderCell>Form</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.vendorId}>
                  <TableCell>
                    <Link href={`/vendors/${row.vendorId}`} className="font-medium text-fg hover:underline">
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell className="max-sm:hidden">
                    {row.w9OnFile ? 'On file' : <Badge tone="warning">Missing</Badge>}
                  </TableCell>
                  <TableCell numeric className="max-sm:hidden">
                    {row.payments}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.paidCents)}</TableCell>
                  <TableCell>
                    {row.needsForm ? (
                      <Badge tone="info">Likely needs a 1099</Badge>
                    ) : (
                      <span className="text-fg-muted">Under {formatCents(report.threshold)}</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/* ------------------------------------------------------------------ cash in and out */

export async function CashPage({ page, query }: { readonly page: LedgerPage; readonly query: Query }) {
  const [report, today] = await Promise.all([
    cashInOut(page.ctx, { from: query.from, to: query.to }),
    orgToday(page.ctx),
  ]);
  const net = BigInt(report.inCents) - BigInt(report.outCents);
  return (
    <Page
      title="Cash in and out"
      subtitle="Money into and out of your bank and card accounts, week by week (Monday to Sunday). Moves between your own accounts are left out."
      actions={
        <Actions page={page} slug="cash" csv={csvHref('cash.csv', { from: report.from, to: report.to })} />
      }
    >
      <ReportFilters
        path="/reports/cash"
        filters={[
          { kind: 'date', key: 'from', label: 'From', value: report.from, max: today },
          { kind: 'date', key: 'to', label: 'To', value: report.to, max: today },
        ]}
      />
      <Panel bodyClassName="p-0">
        <Table aria-label="Cash by week" data-testid="cash-report">
          <TableHead>
            <tr>
              <TableHeaderCell>Week of</TableHeaderCell>
              <TableHeaderCell numeric>Money in</TableHeaderCell>
              <TableHeaderCell numeric>Money out</TableHeaderCell>
              <TableHeaderCell numeric>Net</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {report.weeks.map((week) => (
              <TableRow key={week.weekOf}>
                <TableCell className="whitespace-nowrap">{formatIsoDate(week.weekOf)}</TableCell>
                <TableCell numeric>{formatCents(week.inCents)}</TableCell>
                <TableCell numeric>{formatCents(week.outCents)}</TableCell>
                <TableCell
                  numeric
                  className={BigInt(week.netCents) < BigInt(0) ? 'text-danger-text' : undefined}
                >
                  {formatCents(week.netCents)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Total>
          In {formatCents(report.inCents)}, out {formatCents(report.outCents)}, net {formatCents(net)}.
        </Total>
      </Panel>
    </Page>
  );
}

/* ------------------------------------------------------------------ earned vs billed */

export async function EarnedVsBilledPage({
  page,
  query,
}: {
  readonly page: LedgerPage;
  readonly query: Query;
}) {
  const [report, today] = await Promise.all([
    earnedVsBilled(page.ctx, { through: query.through }),
    orgToday(page.ctx),
  ]);
  return (
    <Page
      title="Earned vs billed"
      subtitle={`Work done in Pulse against what was invoiced, per job, through ${formatIsoDate(report.through)}.`}
      actions={
        <Actions
          page={page}
          slug="earned-vs-billed"
          csv={csvHref('earned-vs-billed.csv', { through: report.through })}
        />
      }
    >
      <ReportFilters
        path="/reports/earned-vs-billed"
        filters={[{ kind: 'date', key: 'through', label: 'Through', value: report.through, max: today }]}
      />
      {!report.pulse ? (
        <EmptyState
          title="This report needs Pulse"
          description="Pulse counts the work done on each job. Without it, Ledger only knows what was invoiced, so there is nothing to compare."
          illustration="workspace"
          actions={<ButtonLink href="/settings/apps">See connected apps</ButtonLink>}
        />
      ) : report.rows.length === 0 ? (
        <EmptyState
          title="Everything earned is billed"
          description="Every job's work done through this date is on an invoice."
          illustration="favorites"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Earned vs billed by job" data-testid="earned-vs-billed">
            <TableHead>
              <tr>
                <TableHeaderCell>Job</TableHeaderCell>
                <TableHeaderCell numeric className="max-sm:hidden">
                  Earned
                </TableHeaderCell>
                <TableHeaderCell numeric className="max-sm:hidden">
                  Billed
                </TableHeaderCell>
                <TableHeaderCell numeric>Not billed yet</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.jobId}>
                  <TableCell>
                    <span className="font-mono text-fg">{row.jobNumber}</span>
                    {row.customer ? (
                      <span className="block text-xs text-fg-muted">{row.customer}</span>
                    ) : null}
                  </TableCell>
                  <TableCell numeric className="max-sm:hidden">
                    {formatCents(row.earnedCents)}
                  </TableCell>
                  <TableCell numeric className="max-sm:hidden">
                    {formatCents(row.billedCents)}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.gapCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Total>
            Not billed yet in all: {formatCents(report.gapCents)}. A minus sign means a job was billed ahead
            of its work.
          </Total>
        </Panel>
      )}
    </Page>
  );
}

/* ------------------------------------------------------------------ audit log */

const AREA_WORDS: Readonly<Record<string, string>> = {
  invoice: 'Invoices',
  credit_note: 'Credit notes',
  payment: 'Payments',
  writeoff: 'Write offs',
  dispute: 'Disputes',
  promise: 'Promises',
  reminder: 'Reminders',
  bill: 'Bills',
  expense: 'Expenses',
  bank: 'Bank',
  reconcile: 'Reconciliations',
  journal: 'Journal',
  period: 'Close',
  sync: 'QuickBooks',
  import: 'Imports',
  export: 'Exports',
  role: 'Roles',
  settings: 'Settings',
  data: 'Data',
  sample: 'Sample data',
  opening: 'Opening',
  payroll: 'Payroll',
};

export async function AuditLogView({
  page,
  query,
  path,
}: {
  readonly page: LedgerPage;
  readonly query: Query;
  readonly path: string;
}) {
  const [log, today] = await Promise.all([
    auditLog(page.ctx, {
      from: query.from,
      to: query.to,
      area: query.area,
      person: query.person,
      before: query.before,
    }),
    orgToday(page.ctx),
  ]);
  const keep = { from: log.from, to: log.to, area: log.area, person: log.person };
  const nextHref = log.next
    ? `${path}?${new URLSearchParams(Object.entries({ ...keep, before: log.next }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString()}`
    : null;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <ReportFilters
          path={path}
          testId="audit-filters"
          filters={[
            { kind: 'date', key: 'from', label: 'From', value: log.from, max: today },
            { kind: 'date', key: 'to', label: 'To', value: log.to, max: today },
            {
              kind: 'select',
              key: 'area',
              label: 'What',
              value: log.area ?? 'all',
              options: [
                { value: 'all', label: 'Everything' },
                ...AUDIT_AREAS.map((area) => ({ value: area, label: AREA_WORDS[area] ?? area })),
              ],
            },
            {
              kind: 'search',
              key: 'person',
              label: 'Person',
              value: log.person,
              placeholder: 'Anyone',
              options: log.people.map((person) => ({ value: person.id, label: person.name })),
            },
          ]}
        />
        {page.can('export:run') ? (
          <div className="mb-4 print:hidden">
            <DownloadLink
              href={csvHref('audit-log.csv', keep)}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-audit-log"
            >
              CSV
            </DownloadLink>
          </div>
        ) : null}
      </div>
      {log.rows.length === 0 ? (
        <EmptyState
          title="Nothing changed in these dates"
          description="Every change in Ledger writes who did it, when, and what it was before and after. Pick wider dates to see more."
          illustration="notifications"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <AuditRows rows={log.rows} />
          {nextHref ? (
            <div className="border-t border-border-subtle px-4 py-3 print:hidden">
              <ButtonLink href={nextHref} variant="secondary">
                Older changes
              </ButtonLink>
            </div>
          ) : null}
        </Panel>
      )}
    </>
  );
}

export async function AuditLogPage({ page, query }: { readonly page: LedgerPage; readonly query: Query }) {
  return (
    <Page
      title="Audit log"
      subtitle="Who changed what, and when. Nothing here can be edited or removed."
      actions={
        <div className="flex gap-2 print:hidden">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          <PrintButton />
        </div>
      }
    >
      <AuditLogView
        page={page}
        query={query.area === 'all' ? { ...query, area: undefined } : query}
        path="/reports/audit-log"
      />
    </Page>
  );
}

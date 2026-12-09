import 'server-only';
import Link from 'next/link';
import { Download, FileText } from 'lucide-react';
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
import { AgingBar, bucketTitle } from '@/features/collections/aging-bar';
import { agingReport } from '@/server/domain/aging-reads';
import { customerStatement, statementCustomers } from '@/server/domain/statements';
import { orgToday } from '@/server/domain/invoices';
import { AsOfPicker, StatementPicker } from '@/features/collections/as-of-picker';
import { isUuid } from '@/server/domain/_shared';
import type { LedgerPage } from '@/server/page';
import { AGING_BUCKETS } from '@/lib/calc/aging';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

/** `/reports/ar-aging?asOf=&view=detail` (SPEC 4.13): money owed to you by age, by customer or by invoice. */
export async function ArAgingReport({
  page,
  asOf,
  view,
}: {
  readonly page: LedgerPage;
  readonly asOf?: string;
  readonly view?: string;
}) {
  const report = await agingReport(page.ctx, asOf && isIsoDate(asOf) ? asOf : null);
  const detail = view === 'detail';
  const tab = (id: 'summary' | 'detail', label: string) => (
    <Link
      href={`/reports/ar-aging?asOf=${report.asOf}${id === 'detail' ? '&view=detail' : ''}`}
      aria-current={(id === 'detail') === detail ? 'page' : undefined}
      className="border-b-2 border-transparent px-2 py-2 text-sm font-medium text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
    >
      {label}
    </Link>
  );
  return (
    <Page
      title="Money owed to you by age"
      subtitle={`As of ${formatIsoDate(report.asOf)}. Credits come off the total and never sit in an age column.`}
      tabs={
        <nav aria-label="Views" className="flex gap-1 px-6">
          {tab('summary', 'By customer')}
          {tab('detail', 'By invoice')}
        </nav>
      }
      actions={
        <div className="flex gap-2">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          {page.can('export:run') ? (
            <DownloadLink
              href={`/api/v1/reports/${detail ? 'ar-aging-detail' : 'ar-aging'}.csv?asOf=${report.asOf}`}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-ar-aging"
            >
              CSV
            </DownloadLink>
          ) : null}
        </div>
      }
    >
      <div className="mb-4">
        <AsOfPicker
          path="/reports/ar-aging"
          asOf={report.asOf}
          today={report.today}
          params={{ view: detail ? 'detail' : null }}
        />
      </div>
      {report.customers.length === 0 ? (
        <EmptyState
          title="Nothing was open"
          description="This report fills in once invoices are sent on or before the as of date."
          illustration="board"
        />
      ) : (
        <div className="flex flex-col gap-4">
          <Panel>
            <AgingBar buckets={report.totals} />
          </Panel>
          <Panel bodyClassName="p-0">
            {detail ? (
              <Table aria-label="Aging by invoice" data-testid="ar-aging-detail">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Customer</TableHeaderCell>
                    <TableHeaderCell>Invoice</TableHeaderCell>
                    <TableHeaderCell>Due</TableHeaderCell>
                    <TableHeaderCell numeric>Days late</TableHeaderCell>
                    <TableHeaderCell>Age</TableHeaderCell>
                    <TableHeaderCell numeric>In dispute</TableHeaderCell>
                    <TableHeaderCell numeric>Open</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {report.customers.flatMap((row) =>
                    row.invoices.map((invoice) => (
                      <TableRow key={invoice.id}>
                        <TableCell>{row.name}</TableCell>
                        <TableCell>
                          <Link
                            href={routes.invoice(invoice.number ?? invoice.id)}
                            className="tabular-nums hover:underline"
                          >
                            {invoice.number}
                          </Link>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {formatIsoDate(invoice.dueDate ?? invoice.issueDate)}
                        </TableCell>
                        <TableCell numeric>{invoice.daysPastDue > 0 ? invoice.daysPastDue : ''}</TableCell>
                        <TableCell>{bucketTitle(invoice.bucket)}</TableCell>
                        <TableCell numeric>
                          {BigInt(invoice.disputedCents) > BigInt(0)
                            ? formatCents(invoice.disputedCents)
                            : ''}
                        </TableCell>
                        <TableCell numeric>{formatCents(invoice.balanceCents)}</TableCell>
                      </TableRow>
                    )),
                  )}
                </TableBody>
              </Table>
            ) : (
              <Table aria-label="Aging by customer" data-testid="ar-aging-summary">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Customer</TableHeaderCell>
                    {AGING_BUCKETS.map((bucket) => (
                      <TableHeaderCell key={bucket} numeric>
                        {bucketTitle(bucket)}
                      </TableHeaderCell>
                    ))}
                    <TableHeaderCell numeric>Credits</TableHeaderCell>
                    <TableHeaderCell numeric>Total</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {report.customers.map((row) => (
                    <TableRow key={row.customerId}>
                      <TableCell>
                        <Link href={routes.customer(row.customerId)} className="hover:underline">
                          {row.name}
                        </Link>
                      </TableCell>
                      {AGING_BUCKETS.map((bucket) => (
                        <TableCell key={bucket} numeric>
                          {formatCents(row.buckets[bucket])}
                        </TableCell>
                      ))}
                      <TableCell numeric>
                        {BigInt(row.creditsCents) > BigInt(0) ? `(${formatCents(row.creditsCents)})` : ''}
                      </TableCell>
                      <TableCell numeric className="font-semibold">
                        {formatCents(row.totalCents)}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="font-semibold">
                    <TableCell>Total</TableCell>
                    {AGING_BUCKETS.map((bucket) => (
                      <TableCell key={bucket} numeric>
                        {formatCents(report.totals[bucket])}
                      </TableCell>
                    ))}
                    <TableCell numeric>
                      {BigInt(report.creditsCents) > BigInt(0) ? `(${formatCents(report.creditsCents)})` : ''}
                    </TableCell>
                    <TableCell numeric>{formatCents(report.totalCents)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            )}
          </Panel>
        </div>
      )}
    </Page>
  );
}

/** `/reports/customer-statement?customer=&asOf=` (SPEC 4.13): pick a customer, see the statement, open or email the PDF. */
export async function CustomerStatementReport({
  page,
  customer,
  asOf,
}: {
  readonly page: LedgerPage;
  readonly customer?: string;
  readonly asOf?: string;
}) {
  const [list, today] = await Promise.all([statementCustomers(page.ctx), orgToday(page.ctx)]);
  const customers = { rows: list };
  const picked =
    customer && isUuid(customer) && customers.rows.some((row) => row.id === customer) ? customer : null;
  const statement = picked
    ? await customerStatement(page.ctx, picked, asOf && isIsoDate(asOf) ? asOf : null)
    : null;
  return (
    <Page
      title="Customer statement"
      subtitle="Every open invoice and credit of one customer as of a date, as a PDF to send."
      actions={
        <ButtonLink href={routes.reports()} variant="secondary">
          All reports
        </ButtonLink>
      }
    >
      <StatementPicker
        customers={customers.rows}
        customerId={picked}
        asOf={statement?.asOf ?? (asOf && isIsoDate(asOf) ? asOf : today)}
        today={today}
      />
      {!statement ? (
        <EmptyState
          title="Pick a customer"
          description="The statement lists what they owe, oldest first, with credits and the total due. Open it as a PDF or email it from the customer page."
          illustration="board"
        />
      ) : (
        <Panel
          title={`${statement.customer.name}, as of ${formatIsoDate(statement.asOf)}`}
          action={
            <div className="flex gap-2">
              <a
                href={`/api/v1/customers/${statement.customer.id}/statement?asOf=${statement.asOf}`}
                target="_blank"
                rel="noopener"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-input bg-panel px-2.5 text-xs font-medium text-fg no-underline hover:bg-hover"
                data-testid="statement-open-pdf"
              >
                <FileText aria-hidden className="size-4" />
                Open PDF
              </a>
              <ButtonLink href={routes.customer(statement.customer.id)} size="sm" variant="secondary">
                Email it from the customer
              </ButtonLink>
            </div>
          }
          bodyClassName="p-0"
        >
          <Table aria-label="Statement" data-testid="statement-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Invoice</TableHeaderCell>
                <TableHeaderCell>Date</TableHeaderCell>
                <TableHeaderCell>Due</TableHeaderCell>
                <TableHeaderCell numeric>Days late</TableHeaderCell>
                <TableHeaderCell numeric>Open</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {statement.invoices.map((row) => (
                <TableRow key={row.number}>
                  <TableCell className="tabular-nums">{row.number}</TableCell>
                  <TableCell className="tabular-nums">{formatIsoDate(row.issueDate)}</TableCell>
                  <TableCell className="tabular-nums">
                    {formatIsoDate(row.dueDate ?? row.issueDate)}
                  </TableCell>
                  <TableCell numeric>{row.daysPastDue > 0 ? row.daysPastDue : ''}</TableCell>
                  <TableCell numeric>{formatCents(row.balanceCents)}</TableCell>
                </TableRow>
              ))}
              {statement.credits.map((row) => (
                <TableRow key={row.label}>
                  <TableCell colSpan={4}>{row.label}</TableCell>
                  <TableCell numeric>({formatCents(row.leftCents)})</TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell colSpan={4}>Total due</TableCell>
                <TableCell numeric>{formatCents(statement.totalCents)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

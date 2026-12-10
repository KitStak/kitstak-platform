import 'server-only';
import Link from 'next/link';
import { CheckCircle2, Download } from 'lucide-react';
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
import { AsOfPicker } from '@/features/collections/as-of-picker';
import { apAgingReport } from '@/server/domain/payables-reads';
import type { LedgerPage } from '@/server/page';
import { AGING_BUCKETS } from '@/lib/calc/aging';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

/** `/reports/ap-aging?asOf=&view=detail` (SPEC 4.13): bills to pay by age, by vendor or by bill, tied to the Bills to pay account. */
export async function ApAgingReport({
  page,
  asOf,
  view,
}: {
  readonly page: LedgerPage;
  readonly asOf?: string;
  readonly view?: string;
}) {
  const report = await apAgingReport(page.ctx, asOf && isIsoDate(asOf) ? asOf : null);
  const detail = view === 'detail';
  const ties = report.totalCents === report.booksCents;
  const tab = (id: 'summary' | 'detail', label: string) => (
    <Link
      href={`/reports/ap-aging?asOf=${report.asOf}${id === 'detail' ? '&view=detail' : ''}`}
      aria-current={(id === 'detail') === detail ? 'page' : undefined}
      className="border-b-2 border-transparent px-2 py-2 text-sm font-medium text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
    >
      {label}
    </Link>
  );
  return (
    <Page
      title="Bills to pay by age"
      subtitle={`As of ${formatIsoDate(report.asOf)}. Vendor credits come off the total and never sit in an age column.`}
      tabs={
        <nav aria-label="Views" className="flex gap-1 px-6">
          {tab('summary', 'By vendor')}
          {tab('detail', 'By bill')}
        </nav>
      }
      actions={
        <div className="flex gap-2">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          {page.can('export:run') ? (
            <DownloadLink
              href={`/api/v1/reports/${detail ? 'ap-aging-detail' : 'ap-aging'}.csv?asOf=${report.asOf}`}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-ap-aging"
            >
              CSV
            </DownloadLink>
          ) : null}
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <AsOfPicker
          path="/reports/ap-aging"
          asOf={report.asOf}
          today={report.today}
          params={{ view: detail ? 'detail' : null }}
        />
        <p
          className={`flex items-center gap-1.5 text-sm ${ties ? 'text-success-text' : 'text-danger-text'}`}
          data-testid="ap-ties"
        >
          <CheckCircle2 aria-hidden className="size-4" />
          {ties
            ? `Ties to the books: Bills to pay is ${formatCents(report.booksCents)}.`
            : `The books show ${formatCents(report.booksCents)} in Bills to pay. Ask your accountant to look at the journal.`}
        </p>
      </div>
      {report.vendors.length === 0 ? (
        <EmptyState
          title="Nothing was owed"
          description="This report fills in once bills are approved on or before the as of date."
          illustration="board"
        />
      ) : (
        <div className="flex flex-col gap-4">
          <Panel>
            <AgingBar buckets={report.totals} />
          </Panel>
          <Panel bodyClassName="p-0">
            {detail ? (
              <Table aria-label="Bills to pay by bill" data-testid="ap-aging-detail">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Vendor</TableHeaderCell>
                    <TableHeaderCell>Bill</TableHeaderCell>
                    <TableHeaderCell>Due</TableHeaderCell>
                    <TableHeaderCell numeric>Days late</TableHeaderCell>
                    <TableHeaderCell>Age</TableHeaderCell>
                    <TableHeaderCell numeric>Open</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {report.vendors.flatMap((row) =>
                    row.bills.map((bill) => (
                      <TableRow key={bill.id}>
                        <TableCell>{row.name}</TableCell>
                        <TableCell>
                          <Link
                            href={`/bills/${encodeURIComponent(bill.number ?? bill.id)}`}
                            className="tabular-nums hover:underline"
                          >
                            {bill.number}
                          </Link>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {formatIsoDate(bill.dueDate ?? bill.billDate)}
                        </TableCell>
                        <TableCell numeric>{bill.daysPastDue > 0 ? bill.daysPastDue : ''}</TableCell>
                        <TableCell>{bucketTitle(bill.bucket)}</TableCell>
                        <TableCell numeric>{formatCents(bill.balanceCents)}</TableCell>
                      </TableRow>
                    )),
                  )}
                </TableBody>
              </Table>
            ) : (
              <Table aria-label="Bills to pay by vendor" data-testid="ap-aging-summary">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Vendor</TableHeaderCell>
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
                  {report.vendors.map((row) => (
                    <TableRow key={row.vendorId}>
                      <TableCell>
                        <Link href={routes.vendor(row.vendorId)} className="hover:underline">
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

import 'server-only';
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
import { AsOfPicker } from '@/features/collections/as-of-picker';
import { directionWords, lineAmount } from '@/features/bank/words';
import { unmatchedLines } from '@/server/domain/bank-reads';
import { orgToday } from '@/server/domain/invoices';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

/** `/reports/unmatched-bank?asOf=` (SPEC 4.13): bank and card lines still waiting for a match, oldest first. They block a month's close. */
export async function UnmatchedBankReport({
  page,
  asOf,
}: {
  readonly page: LedgerPage;
  readonly asOf?: string;
}) {
  const [report, today] = await Promise.all([
    unmatchedLines(page.ctx, { asOf: asOf && isIsoDate(asOf) ? asOf : null }),
    orgToday(page.ctx),
  ]);
  return (
    <Page
      title="Unmatched bank lines"
      subtitle={`As of ${formatIsoDate(report.asOf)}. Each one blocks the close of its month until it is matched or marked not ours.`}
      actions={
        <div className="flex gap-2">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          {page.can('export:run') ? (
            <DownloadLink
              href={`/api/v1/reports/unmatched-bank.csv?asOf=${report.asOf}`}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-unmatched-bank"
            >
              CSV
            </DownloadLink>
          ) : null}
        </div>
      }
    >
      <div className="mb-4">
        <AsOfPicker path="/reports/unmatched-bank" asOf={report.asOf} today={today} params={{}} />
      </div>
      {report.rows.length === 0 ? (
        <EmptyState
          title="Every line is matched"
          description="Nothing from your bank or card statements waits for a match on this date."
          illustration="favorites"
          actions={<ButtonLink href={routes.bank()}>Open Bank</ButtonLink>}
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Unmatched bank lines" data-testid="unmatched-report">
            <TableHead>
              <tr>
                <TableHeaderCell>Line</TableHeaderCell>
                <TableHeaderCell className="max-md:hidden">Account</TableHeaderCell>
                <TableHeaderCell numeric className="max-md:hidden">
                  Days waiting
                </TableHeaderCell>
                <TableHeaderCell numeric>Amount</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link
                      href={routes.bankAccount(row.bankAccountId, 'to_match')}
                      className="font-medium text-fg hover:underline"
                    >
                      {row.description}
                    </Link>
                    <span className="block text-xs text-fg-muted">
                      {formatIsoDate(row.postedOn)}
                      {row.checkNumber ? `, check ${row.checkNumber}` : ''}
                      <span className="md:hidden">, {row.accountName}</span>
                    </span>
                  </TableCell>
                  <TableCell className="max-md:hidden">{row.accountName}</TableCell>
                  <TableCell numeric className="max-md:hidden">
                    {row.daysWaiting}
                  </TableCell>
                  <TableCell numeric>
                    {lineAmount(row.amountCents)}
                    <span className="block text-xs text-fg-muted">{directionWords(row.amountCents)}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="border-t border-border-subtle px-4 py-2 text-sm text-fg-secondary">
            Money in waiting {formatCents(report.totalInCents)}. Money out waiting{' '}
            {formatCents(report.totalOutCents)}.
          </p>
        </Panel>
      )}
    </Page>
  );
}

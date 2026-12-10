import 'server-only';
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
import { trialBalance } from '@/server/domain/reports';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

const TYPE_WORDS = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  revenue: 'Income',
  expense: 'Expense',
} as const;

/** `/reports/trial-balance?asOf=YYYY-MM-DD` (SPEC 4.13): every account with its balance as a debit or a credit. */
export async function TrialBalancePage({
  page,
  asOf,
}: {
  readonly page: LedgerPage;
  readonly asOf?: string;
}) {
  const report = await trialBalance(page.ctx, asOf && isIsoDate(asOf) ? asOf : null);
  return (
    <Page
      title="Trial balance"
      subtitle={`Every account with its balance as of ${formatIsoDate(report.asOf)}. The debit and credit columns always add up to the same total.`}
      actions={
        <div className="flex gap-2">
          <ButtonLink href={routes.reports()} variant="secondary">
            All reports
          </ButtonLink>
          {page.can('export:run') ? (
            <DownloadLink
              href={`/api/v1/reports/trial-balance.csv?asOf=${report.asOf}`}
              icon={<Download aria-hidden className="size-4" />}
              testId="export-trial-balance"
            >
              CSV
            </DownloadLink>
          ) : null}
        </div>
      }
    >
      <form
        action="/reports/trial-balance"
        method="get"
        className="mb-4 flex flex-wrap items-end gap-2 text-sm"
      >
        <label className="flex flex-col gap-1 text-xs text-fg-secondary">
          As of (YYYY-MM-DD)
          <input
            name="asOf"
            defaultValue={report.asOf}
            inputMode="numeric"
            className="h-8 w-36 rounded-md border border-border-input bg-panel px-2 text-sm text-fg"
            data-testid="as-of"
          />
        </label>
        <button
          type="submit"
          className="h-8 rounded-md border border-border-input bg-panel px-3 font-medium text-fg hover:bg-hover"
        >
          Show
        </button>
      </form>
      {report.rows.length === 0 ? (
        <EmptyState
          title="No balances yet"
          description="The trial balance fills in once invoices are sent or entries posted on or before this date."
          illustration="board"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Trial balance" data-testid="trial-balance">
            <TableHead>
              <tr>
                <TableHeaderCell>Account</TableHeaderCell>
                <TableHeaderCell>Type</TableHeaderCell>
                <TableHeaderCell numeric>Debit</TableHeaderCell>
                <TableHeaderCell numeric>Credit</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.accountId} data-testid="tb-row">
                  <TableCell>
                    <span className="tabular-nums">{row.number}</span> {row.name}
                  </TableCell>
                  <TableCell className="text-fg-secondary">{TYPE_WORDS[row.type]}</TableCell>
                  <TableCell numeric>{row.debitCents === '0' ? '' : formatCents(row.debitCents)}</TableCell>
                  <TableCell numeric>{row.creditCents === '0' ? '' : formatCents(row.creditCents)}</TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell className="font-semibold">Total</TableCell>
                <TableCell>
                  {report.balanced ? (
                    <Badge tone="success">Balanced</Badge>
                  ) : (
                    <Badge tone="danger">Does not balance</Badge>
                  )}
                </TableCell>
                <TableCell numeric className="font-semibold" data-testid="tb-debit">
                  {formatCents(report.totalDebitCents)}
                </TableCell>
                <TableCell numeric className="font-semibold" data-testid="tb-credit">
                  {formatCents(report.totalCreditCents)}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

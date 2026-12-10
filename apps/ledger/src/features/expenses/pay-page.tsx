import 'server-only';
import Link from 'next/link';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { payBackData } from '@/server/domain/expense-reads';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { VoidPayBackButton } from './expense-actions';
import { PayBackForm } from './pay-back';

/** `/expenses/pay` (SPEC 4.8, 6): pay back approved expenses, several at once in one bank payment. */
export async function PayBackPage({ pick }: { readonly pick: readonly string[] }) {
  const page = await ledgerPage('/expenses/pay', 'expenses');
  if (page.locked) return null;
  if (page.blocked || !page.can('bill:pay'))
    return <PageBlocked title="Pay people back" role={page.access.role} />;
  const data = await payBackData(page.ctx);
  return (
    <Page
      title="Pay people back"
      subtitle={`People who paid for work with their own money. Owed to people now: ${formatCents(data.owedToPeopleCents)}.`}
      actions={
        <ButtonLink href={routes.expenses('to_pay_back')} variant="secondary">
          All expenses
        </ButtonLink>
      }
      width="full"
    >
      <div className="flex flex-col gap-6">
        {data.expenses.length === 0 ? (
          <EmptyState
            title="Nobody is waiting to be paid back"
            description="When an expense someone paid with their own money is approved, it waits here. Pick it, record one payment, and Owed to people goes down."
            illustration="favorites"
            actions={<ButtonLink href={routes.expenses()}>Open Expenses</ButtonLink>}
          />
        ) : (
          <PayBackForm data={data} preselect={pick} />
        )}
        {data.payments.length > 0 ? (
          <Panel title="Past payments to people" bodyClassName="p-0">
            <Table aria-label="Past payments to people" data-testid="payback-history">
              <TableHead>
                <tr>
                  <TableHeaderCell>Payment</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">People</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">From</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                  <TableHeaderCell className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {data.payments.map((row) => (
                  <TableRow key={row.id} className={row.voided ? 'opacity-60' : undefined}>
                    <TableCell>
                      <span className="font-medium tabular-nums">{row.number}</span>
                      <span className="block text-xs text-fg-muted tabular-nums">
                        {formatIsoDate(row.paidOn)}
                        {row.voided
                          ? `, void: ${row.voidReason ?? ''}`
                          : `, ${row.count} ${row.count === 1 ? 'expense' : 'expenses'}`}
                      </span>
                      <span className="block text-xs text-fg-muted md:hidden">{row.people}</span>
                    </TableCell>
                    <TableCell className="max-md:hidden">{row.people || 'Nobody'}</TableCell>
                    <TableCell className="max-md:hidden">{row.accountName}</TableCell>
                    <TableCell numeric>{formatCents(row.amountCents)}</TableCell>
                    <TableCell className="text-right">
                      {row.voided ? null : (
                        <VoidPayBackButton
                          id={row.id}
                          label={`${row.number ?? 'this payment'}, ${formatCents(row.amountCents)}`}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        ) : null}
        <p className="text-xs text-fg-muted">
          Ledger records these payments; it does not move money. Match them to the bank on{' '}
          <Link href={routes.bank()} className="underline">
            Bank
          </Link>
          .
        </p>
      </div>
    </Page>
  );
}

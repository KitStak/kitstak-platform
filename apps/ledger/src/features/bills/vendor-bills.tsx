import 'server-only';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { vendorMoney } from '@/server/domain/payables-reads';
import { vendorBillSettings } from '@/server/domain/bill-settings';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { billDueWords } from './bill-status';
import { VendorBillSettingsForm } from './vendor-bill-settings-form';

const METHOD_WORDS: Readonly<Record<string, string>> = {
  check: 'Check',
  ach: 'ACH',
  wire: 'Wire',
  card: 'Card',
  cash: 'Cash',
};

/** The money part of a vendor page (SPEC 6 `/vendors/[id]`): what you owe them, their bills, payments, totals by year, and who approves their bills. */
export async function VendorBills({
  page,
  vendorId,
  vendorName,
}: {
  readonly page: LedgerPage;
  readonly vendorId: string;
  readonly vendorName: string;
}) {
  const [money, settings] = await Promise.all([
    vendorMoney(page.ctx, vendorId),
    vendorBillSettings(page.ctx, vendorId),
  ]);
  if (!money) return null;
  const canEnter = page.can('bill:enter');
  return (
    <>
      <Panel
        title="Bills"
        className="lg:col-span-2"
        action={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`/bills?tab=all&vendor=${vendorId}`} variant="secondary" size="sm">
              Every bill
            </ButtonLink>
            {canEnter ? (
              <ButtonLink
                href={`${routes.newBill()}?vendor=${vendorId}`}
                size="sm"
                icon={<Plus aria-hidden className="size-4" />}
              >
                New bill
              </ButtonLink>
            ) : null}
          </div>
        }
        bodyClassName="p-0"
      >
        <dl
          className="grid gap-4 border-b border-border-subtle p-4 sm:grid-cols-3"
          data-testid="vendor-money"
        >
          <div>
            <dt className="text-xs font-medium text-fg-secondary">You owe {vendorName}</dt>
            <dd className="text-xl font-semibold text-fg tabular-nums">{formatCents(money.openCents)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Past due</dt>
            <dd
              className={`text-xl font-semibold tabular-nums ${BigInt(money.pastDueCents) > BigInt(0) ? 'text-danger-text' : 'text-fg'}`}
            >
              {formatCents(money.pastDueCents)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Credits to use</dt>
            <dd className="text-xl font-semibold text-fg tabular-nums">{formatCents(money.creditsCents)}</dd>
          </div>
        </dl>
        {money.openBills.length === 0 ? (
          <p className="p-4 text-sm text-fg-secondary">
            Nothing open with {vendorName}. Bills you approve show here until they are paid.
          </p>
        ) : (
          <Table aria-label="Open bills">
            <TableHead>
              <tr>
                <TableHeaderCell>Bill</TableHeaderCell>
                <TableHeaderCell>Due</TableHeaderCell>
                <TableHeaderCell numeric>Left</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {money.openBills.map((bill) => (
                <TableRow key={bill.id}>
                  <TableCell>
                    <Link
                      href={`/bills/${encodeURIComponent(bill.number ?? bill.id)}`}
                      className="font-medium tabular-nums hover:underline"
                    >
                      {bill.number}
                    </Link>
                    {bill.status === 'credit' ? (
                      <span className="ml-2 text-xs text-fg-muted">Credit</span>
                    ) : null}
                    {bill.vendorRef ? (
                      <span className="block text-xs text-fg-muted">Their no. {bill.vendorRef}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="tabular-nums">{formatIsoDate(bill.dueDate ?? bill.billDate)}</span>
                    {bill.daysPastDue !== null ? (
                      <span
                        className={`block text-xs ${bill.daysPastDue > 0 ? 'text-warning-text' : 'text-fg-muted'}`}
                      >
                        {billDueWords(bill.daysPastDue)}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell numeric>{formatCents(bill.balanceCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      <Panel title="Payments" bodyClassName="p-0">
        {money.payments.length === 0 ? (
          <p className="p-4 text-sm text-fg-secondary">No payments to {vendorName} yet.</p>
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="vendor-payments">
            {money.payments.map((payment) => (
              <li
                key={payment.id}
                className={`flex items-start justify-between gap-3 px-4 py-2.5 text-sm ${payment.voided ? 'opacity-60' : ''}`}
              >
                <span>
                  <span className="font-medium tabular-nums">{payment.number}</span>{' '}
                  <span className="text-fg-secondary">
                    {METHOD_WORDS[payment.method] ?? payment.method}
                    {payment.reference ? ` ${payment.reference}` : ''}
                  </span>
                  {payment.voided ? (
                    <Badge tone="neutral" className="ml-2">
                      Void
                    </Badge>
                  ) : null}
                  <span className="block text-xs text-fg-muted">
                    {payment.bills.length > 0 ? `Paid ${payment.bills.join(', ')}` : ''}
                  </span>
                </span>
                <span className="text-right tabular-nums">
                  {formatCents(payment.amountCents)}
                  <span className="block text-xs text-fg-muted">{formatIsoDate(payment.paidOn)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Totals by year" bodyClassName="p-0">
        {money.byYear.length === 0 ? (
          <p className="p-4 text-sm text-fg-secondary">Totals show once you approve their first bill.</p>
        ) : (
          <Table aria-label="Totals by year">
            <TableHead>
              <tr>
                <TableHeaderCell>Year</TableHeaderCell>
                <TableHeaderCell numeric>Billed</TableHeaderCell>
                <TableHeaderCell numeric>Paid</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {money.byYear.map((row) => (
                <TableRow key={row.year}>
                  <TableCell className="tabular-nums">{row.year}</TableCell>
                  <TableCell numeric>{formatCents(row.billedCents)}</TableCell>
                  <TableCell numeric>{formatCents(row.paidCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      <Panel title="Approving their bills" className="lg:col-span-2">
        <VendorBillSettingsForm
          vendorId={vendorId}
          vendorName={vendorName}
          defaultApproverId={settings.defaultApproverId}
          autoApprove={settings.autoApprove}
          approvers={settings.approvers}
          autoApproveBelowCents={settings.autoApproveBelowCents}
          canChange={canEnter}
          canTrust={page.can('settings:manage')}
        />
      </Panel>
    </>
  );
}

import 'server-only';
import { ClosedMonthBanner } from '@/features/close/closed-month-banner';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Landmark, Plus } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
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
import { PageBlocked } from '@/features/access/page-blocked';
import { Fact } from '@/features/setup/parts';
import {
  depositsView,
  getPaymentDetail,
  listPayments,
  paymentFormData,
  PAYMENT_TABS,
  type PaymentTab,
} from '@/server/domain/payment-reads';
import { isUuid } from '@/server/domain/_shared';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { PAYMENT_METHOD_LABELS } from '@/lib/ledger-enums';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import {
  ApplyCreditForm,
  DepositForm,
  RefundButton,
  RemoveApplicationButton,
  VoidMoneyButton,
} from './payment-actions';
import { PaymentForm } from './payment-form';

const TAB_LABELS: Readonly<Record<PaymentTab, string>> = {
  received: 'Received',
  unapplied: 'Credits to apply',
  refunds: 'Refunds',
  deposits: 'Deposits',
};

const EMPTY: Readonly<Record<Exclude<PaymentTab, 'deposits'>, { title: string; text: string }>> = {
  received: {
    title: 'No payments yet',
    text: 'When a customer pays, record it here. One payment can pay several invoices or part of one, and whatever is left becomes their credit.',
  },
  unapplied: {
    title: 'No credits waiting',
    text: 'Money a customer paid that is not on an invoice yet shows here, ready to apply to their next invoice or to pay back.',
  },
  refunds: {
    title: 'No refunds',
    text: 'When you pay a customer back from a credit or a credit note, it shows here.',
  },
};

function tabHref(tab: PaymentTab, q: string): string {
  const params = new URLSearchParams();
  if (tab !== 'received') params.set('tab', tab);
  if (q) params.set('q', q);
  const text = params.toString();
  return text ? `/payments?${text}` : '/payments';
}

/** `/payments` (SPEC 6): payments received, credits to apply, refunds, and deposits. */
export async function PaymentsPage({
  tab: rawTab,
  q: rawQ,
  customer,
}: {
  readonly tab?: string;
  readonly q?: string;
  readonly customer?: string;
}) {
  const page = await ledgerPage('/payments', 'payments');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Payments" role={page.access.role} />;
  const tab: PaymentTab = (PAYMENT_TABS as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as PaymentTab)
    : 'received';
  const q = rawQ?.trim().slice(0, 80) ?? '';
  const canRecord = page.can('payment:record');
  const list = await listPayments(page.ctx, {
    tab: tab === 'deposits' ? 'received' : tab,
    q,
    customerId: customer && isUuid(customer) ? customer : null,
  });
  const tabs = (
    <nav aria-label="Views" className="flex gap-1 overflow-x-auto px-6">
      {PAYMENT_TABS.map((id) => (
        <Link
          key={id}
          href={tabHref(id, q)}
          aria-current={id === tab ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
          data-testid={`tab-${id}`}
        >
          {TAB_LABELS[id]} <span className="text-fg-muted tabular-nums">{list.counts[id]}</span>
        </Link>
      ))}
    </nav>
  );
  const actions = canRecord ? (
    <ButtonLink
      href={routes.newPayment()}
      icon={<Plus aria-hidden className="size-4" />}
      testId="new-payment"
    >
      Record payment
    </ButtonLink>
  ) : null;
  const header = {
    title: 'Payments',
    subtitle: 'Money customers paid you, credits waiting to be applied, refunds and deposits.',
    actions,
    tabs,
  };

  if (tab === 'deposits') {
    const view = await depositsView(page.ctx);
    return (
      <Page {...header}>
        <div className="flex flex-col gap-4">
          <Panel title="Waiting to be deposited">
            {canRecord ? (
              <DepositForm
                waiting={view.waiting}
                banks={view.banks}
                feeAccounts={view.feeAccounts}
                today={view.today}
              />
            ) : (
              <p className="text-sm text-fg-secondary">
                {view.waiting.length} payments are waiting to be deposited.
              </p>
            )}
          </Panel>
          <Panel title="Deposits made" bodyClassName="p-0">
            {view.deposits.length === 0 ? (
              <p className="p-4 text-sm text-fg-secondary">
                No deposits yet. A deposit groups the checks and card payments that went to the bank together,
                so it matches one line on your bank statement.
              </p>
            ) : (
              <Table aria-label="Deposits" data-testid="deposits-table">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Date</TableHeaderCell>
                    <TableHeaderCell>Into</TableHeaderCell>
                    <TableHeaderCell>Payments</TableHeaderCell>
                    <TableHeaderCell numeric>Fee</TableHeaderCell>
                    <TableHeaderCell numeric>Into the bank</TableHeaderCell>
                    <TableHeaderCell aria-label="Actions" />
                  </tr>
                </TableHead>
                <TableBody>
                  {view.deposits.map((deposit) => (
                    <TableRow
                      key={deposit.id}
                      className={deposit.voided ? 'opacity-60' : undefined}
                      data-testid="deposit-row"
                    >
                      <TableCell className="tabular-nums">
                        {formatIsoDate(deposit.depositedOn)}
                        {deposit.voided ? (
                          <span className="block text-xs text-danger-text">
                            Void: {deposit.voided.reason}
                          </span>
                        ) : null}
                        {deposit.entryNumber ? (
                          <Link
                            href={`/journal/${deposit.entryNumber}`}
                            className="block text-xs text-fg-muted hover:underline"
                          >
                            {deposit.entryNumber}
                          </Link>
                        ) : null}
                      </TableCell>
                      <TableCell>{deposit.bankName}</TableCell>
                      <TableCell>
                        <ul className="flex flex-wrap gap-1">
                          {deposit.payments.map((payment) => (
                            <li key={payment.id}>
                              <Link
                                href={`/payments/${encodeURIComponent(payment.number ?? payment.id)}`}
                                className="text-sm hover:underline"
                              >
                                <Badge tone="outline">
                                  {payment.number} {formatCents(payment.amountCents)}
                                </Badge>
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </TableCell>
                      <TableCell numeric>
                        {BigInt(deposit.feeCents) > BigInt(0) ? formatCents(deposit.feeCents) : ''}
                      </TableCell>
                      <TableCell numeric>
                        {formatCents(BigInt(deposit.totalCents) - BigInt(deposit.feeCents))}
                      </TableCell>
                      <TableCell className="text-right">
                        {canRecord && !deposit.voided && !deposit.monthClosed ? (
                          deposit.matched ? (
                            <span className="text-xs text-fg-muted">Matched on Bank</span>
                          ) : (
                            <VoidMoneyButton
                              what="deposit"
                              id={deposit.id}
                              size="xs"
                              label={`the deposit of ${formatIsoDate(deposit.depositedOn)}`}
                              description={`The ${formatCents(BigInt(deposit.totalCents) - BigInt(deposit.feeCents))} comes back out of ${deposit.bankName}, and its ${deposit.payments.length === 1 ? 'payment waits' : `${deposit.payments.length} payments wait`} to be deposited again.`}
                            />
                          )
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </div>
      </Page>
    );
  }

  return (
    <Page {...header}>
      <form action="/payments" method="get" className="mb-4 flex flex-wrap items-center gap-2" role="search">
        {tab !== 'received' ? <input type="hidden" name="tab" value={tab} /> : null}
        <label htmlFor="payment-search" className="sr-only">
          Search payments
        </label>
        <input
          id="payment-search"
          name="q"
          defaultValue={q}
          placeholder="Number, customer or check number"
          className="h-8 w-72 max-w-full rounded-md border border-border-input bg-panel px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-focus"
        />
        <button
          type="submit"
          className="h-8 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        >
          Search
        </button>
      </form>
      {list.rows.length === 0 ? (
        <EmptyState
          title={q ? 'Nothing matches' : EMPTY[tab].title}
          description={q ? 'Try a number, a customer name or a check number.' : EMPTY[tab].text}
          illustration="inbox"
          actions={
            canRecord && !q && tab === 'received' ? (
              <ButtonLink href={routes.newPayment()}>Record payment</ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Payments" data-testid="payments-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Number</TableHeaderCell>
                <TableHeaderCell>Customer</TableHeaderCell>
                <TableHeaderCell>Date</TableHeaderCell>
                <TableHeaderCell>How</TableHeaderCell>
                <TableHeaderCell>Where it went</TableHeaderCell>
                <TableHeaderCell numeric>Amount</TableHeaderCell>
                {tab !== 'refunds' ? <TableHeaderCell numeric>Credit left</TableHeaderCell> : null}
              </tr>
            </TableHead>
            <TableBody>
              {list.rows.map((row) => (
                <TableRow key={row.id} data-testid="payment-row">
                  <TableCell>
                    <Link
                      href={`/payments/${encodeURIComponent(row.number ?? row.id)}`}
                      className="font-medium text-fg tabular-nums hover:underline"
                    >
                      {row.number}
                    </Link>
                    {row.kind === 'refund' ? (
                      <span className="ml-2 text-xs text-fg-muted">Refund</span>
                    ) : null}
                    {row.voided ? (
                      <Badge tone="danger" className="ml-2">
                        Void
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Link href={routes.customer(row.customerId)} className="hover:underline">
                      {row.customerName}
                    </Link>
                  </TableCell>
                  <TableCell className="tabular-nums">{formatIsoDate(row.receivedOn)}</TableCell>
                  <TableCell>
                    {PAYMENT_METHOD_LABELS[row.method]}
                    {row.reference ? (
                      <span className="block text-xs text-fg-muted">{row.reference}</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {row.voided ? (
                      ''
                    ) : row.kind === 'refund' ? (
                      `Paid from ${row.depositedTo}`
                    ) : row.undeposited ? (
                      row.deposited ? (
                        <Badge tone="success">Deposited</Badge>
                      ) : (
                        <Badge tone="warning">Not in the bank yet</Badge>
                      )
                    ) : (
                      row.depositedTo
                    )}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.amountCents)}</TableCell>
                  {tab !== 'refunds' ? (
                    <TableCell numeric>
                      {row.kind === 'received' && !row.voided && BigInt(row.unappliedCents) > BigInt(0)
                        ? formatCents(row.unappliedCents)
                        : ''}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/** `/payments/new` (SPEC 6): `?customer=<id>` starts with a customer, `&invoice=<id>` with that invoice's amount. */
export async function NewPaymentPage({
  customer,
  invoice,
}: {
  readonly customer?: string;
  readonly invoice?: string;
}) {
  const page = await ledgerPage('/payments/new', 'payments');
  if (page.locked) return null;
  if (page.blocked || !page.can('payment:record'))
    return <PageBlocked title="Record payment" role={page.access.role} />;
  const customerId = customer && isUuid(customer) ? customer : null;
  const data = await paymentFormData(page.ctx, customerId);
  if (data.customers.length === 0) {
    return (
      <Page title="Record payment">
        <EmptyState
          title="Add a customer first"
          description="A payment comes from a customer. Add your customers, send them invoices, then record what they pay."
          illustration="workspace"
          actions={<ButtonLink href={routes.customers()}>Open Customers</ButtonLink>}
        />
      </Page>
    );
  }
  return (
    <Page
      title="Record payment"
      subtitle="Money a customer paid you. Ledger records it; it does not move money."
      actions={
        <ButtonLink href={routes.payments()} variant="secondary">
          All payments
        </ButtonLink>
      }
    >
      <PaymentForm
        data={data}
        initialCustomerId={
          customerId && data.customers.some((row) => row.id === customerId) ? customerId : null
        }
        focusInvoiceId={invoice && isUuid(invoice) ? invoice : null}
      />
    </Page>
  );
}

/** `/payments/[ref]` (SPEC 6): one payment or refund, what it pays, what is left, its entries. */
export async function PaymentPage({ refValue }: { readonly refValue: string }) {
  const page = await ledgerPage(`/payments/${refValue}`, 'payments');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Payment" role={page.access.role} />;
  const detail = await getPaymentDetail(page.ctx, refValue);
  if (!detail) notFound();
  const canRecord = page.can('payment:record');
  const left = BigInt(detail.unappliedCents);
  const refund = detail.kind === 'refund';
  const voided = detail.voided !== null;
  const liveApps = detail.applications.filter((app) => !app.removedAt);
  const canVoid =
    canRecord && !refund && !voided && !detail.monthClosed && !liveApps.some((app) => app.monthClosed);
  return (
    <Page
      title={`${refund ? 'Refund' : 'Payment'} ${detail.number ?? ''}`}
      subtitle={detail.customer.name}
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={routes.payments()} variant="secondary">
            All payments
          </ButtonLink>
          {canRecord && !refund && !voided && left > BigInt(0) ? (
            <RefundButton
              from={{ kind: 'payment', id: detail.id }}
              leftCents={detail.unappliedCents}
              banks={detail.banks}
              today={detail.today}
              notBefore={detail.receivedOn}
              label={detail.number ?? 'this credit'}
            />
          ) : null}
          {canRecord && !refund ? (
            <ButtonLink href={`${routes.newPayment()}?customer=${detail.customer.id}`} variant="secondary">
              Record another
            </ButtonLink>
          ) : null}
          {canVoid && !detail.deposit && !detail.bankMatched && detail.refunds.length === 0 ? (
            <VoidMoneyButton
              what="payment"
              id={detail.id}
              label={detail.number ?? 'this payment'}
              description={
                liveApps.length > 0
                  ? `Use this when a check bounced or the money was put on the wrong customer. ${liveApps.map((app) => app.invoiceNumber).join(', ')} ${liveApps.length === 1 ? 'is' : 'are'} owed again, and the ${formatCents(detail.amountCents)} comes back out of ${detail.undeposited ? 'the money waiting to go to the bank' : detail.depositedTo}.`
                  : `Use this when a check bounced or the money was put on the wrong customer. The ${formatCents(detail.amountCents)} credit goes away.`
              }
            />
          ) : null}
        </div>
      }
    >
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]" data-testid="payment-detail">
        <div className="flex min-w-0 flex-col gap-4">
          <ClosedMonthBanner
            ctx={page.ctx}
            date={detail.receivedOn}
            instead="What is left of it can still be applied to invoices in an open month."
          />
          {detail.voided ? (
            <p
              role="status"
              className="rounded-md border border-danger/40 bg-danger-subtle px-3 py-2 text-sm text-danger-text"
              data-testid="payment-void-banner"
            >
              This payment is void since {formatIsoDate(detail.voided.on)}: {detail.voided.reason}. It pays
              nothing and counts for nothing.
            </p>
          ) : canRecord && !refund && (detail.deposit || detail.bankMatched) ? (
            <p className="text-xs text-fg-muted">
              {detail.deposit
                ? 'To void this payment, void its deposit first on Payments, Deposits.'
                : 'To void this payment, undo its bank match on Bank first.'}
            </p>
          ) : null}
          <Panel>
            <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <Fact label="Amount" value={formatCents(detail.amountCents)} />
              {!refund && !voided ? (
                <Fact label="Credit left" value={formatCents(detail.unappliedCents)} />
              ) : null}
              <Fact label={refund ? 'Paid back on' : 'Received'} value={formatIsoDate(detail.receivedOn)} />
              <Fact
                label="How"
                value={`${PAYMENT_METHOD_LABELS[detail.method]}${detail.reference ? ` ${detail.reference}` : ''}`}
              />
              <Fact
                label={refund ? 'Paid from' : 'Where the money is'}
                value={
                  refund
                    ? detail.depositedTo
                    : detail.undeposited
                      ? detail.deposit
                        ? 'In the bank'
                        : 'Not in the bank yet'
                      : `In ${detail.depositedTo}`
                }
              />
              {detail.refundOf ? <Fact label="Pays back" value={detail.refundOf.number} /> : null}
            </dl>
            {!refund && !voided && detail.undeposited ? (
              <p className="mt-3 flex items-center gap-2 text-sm text-fg-secondary">
                <Landmark aria-hidden className="size-4" />
                {detail.deposit
                  ? `Deposited on ${formatIsoDate(detail.deposit.depositedOn)}.`
                  : 'You still have it. When it goes to the bank, put it on a deposit with the others from that trip.'}
                {!detail.deposit ? (
                  <Link href="/payments?tab=deposits" className="underline">
                    Open Deposits
                  </Link>
                ) : null}
              </p>
            ) : null}
            {detail.memo ? (
              <p className="mt-3 text-sm whitespace-pre-wrap text-fg-secondary">{detail.memo}</p>
            ) : null}
          </Panel>

          {!refund ? (
            <Panel title="Invoices it pays" bodyClassName="p-0">
              {detail.applications.length === 0 ? (
                <p className="p-4 text-sm text-fg-secondary">
                  Not applied to any invoice yet. All of it is the customer&apos;s credit.
                </p>
              ) : (
                <Table aria-label="Applications" data-testid="payment-applications">
                  <TableHead>
                    <tr>
                      <TableHeaderCell>Invoice</TableHeaderCell>
                      <TableHeaderCell>Applied on</TableHeaderCell>
                      <TableHeaderCell numeric>Amount</TableHeaderCell>
                      <TableHeaderCell aria-label="Actions" />
                    </tr>
                  </TableHead>
                  <TableBody>
                    {detail.applications.map((app) => (
                      <TableRow key={app.id} className={app.removedAt ? 'opacity-60' : undefined}>
                        <TableCell className="whitespace-nowrap">
                          <Link
                            href={routes.invoice(app.invoiceNumber ?? app.invoiceId)}
                            className="font-medium text-fg tabular-nums underline decoration-primary underline-offset-2 hover:decoration-2"
                            data-testid="payment-application-invoice"
                          >
                            {app.invoiceNumber ?? 'Draft invoice'}
                          </Link>
                          {app.removedAt ? <span className="ml-2 text-xs text-fg-muted">Removed</span> : null}
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {formatIsoDate(app.appliedOn)}
                        </TableCell>
                        <TableCell numeric>{formatCents(app.amountCents)}</TableCell>
                        <TableCell className="text-right">
                          {canRecord && !app.removedAt && !app.monthClosed && !detail.monthClosed ? (
                            <RemoveApplicationButton
                              id={app.id}
                              label={`${formatCents(app.amountCents)} on ${app.invoiceNumber}`}
                            />
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Panel>
          ) : null}

          {canRecord && !refund && !voided && left > BigInt(0) ? (
            <Panel title={`Apply the ${formatCents(left)} credit`}>
              <ApplyCreditForm
                paymentId={detail.id}
                leftCents={detail.unappliedCents}
                invoices={detail.openInvoices}
                today={detail.today}
                notBefore={detail.receivedOn}
              />
            </Panel>
          ) : null}
        </div>

        <div className="flex flex-col gap-4">
          {detail.refunds.length > 0 ? (
            <Panel title="Paid back">
              <ul className="flex flex-col gap-2 text-sm">
                {detail.refunds.map((row) => (
                  <li key={row.id} className="flex justify-between gap-3">
                    <Link
                      href={`/payments/${encodeURIComponent(row.number ?? row.id)}`}
                      className="underline tabular-nums"
                    >
                      {row.number}
                    </Link>
                    <span className="tabular-nums">
                      {formatCents(row.amountCents)} on {formatIsoDate(row.refundedOn)}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel title="Entries">
            <ul className="flex flex-col gap-2 text-sm" data-testid="payment-entries">
              {detail.entries.map((entry) => (
                <li key={entry.id} className="flex justify-between gap-3">
                  <Link href={`/journal/${entry.number}`} className="underline tabular-nums">
                    {entry.number}
                  </Link>
                  <span className="text-fg-secondary tabular-nums">
                    {entry.reverses ? 'Reversing, ' : ''}
                    {formatIsoDate(entry.entryDate)}, {formatCents(entry.totalCents)}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Customer">
            <p className="text-sm">
              <Link href={routes.customer(detail.customer.id)} className="font-medium underline">
                {detail.customer.name}
              </Link>
            </p>
            <p className="mt-1 text-xs text-fg-muted">Their invoices, credits and statement.</p>
          </Panel>
        </div>
      </div>
    </Page>
  );
}

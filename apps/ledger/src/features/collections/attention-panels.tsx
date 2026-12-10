'use client';
/**
 * The top of `/collections` (SPEC 6): write offs waiting for approval, promises to pay that were
 * missed, and open disputes. Home's "Needs you" items land here, so each row can be acted on
 * without hunting: approve or turn down, follow up again, or open the invoice to settle it.
 */
import Link from 'next/link';
import { Badge } from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { decideWriteOffAction } from '@/server/actions/collections';
import type { CollectionsAttention } from '@/server/domain/collections-attention';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ATTENTION_ANCHORS } from './anchors';
import { FollowUpActions, type FollowUpCustomer } from './follow-up-actions';
import { RowAction } from './row-action';

interface AttentionPanelsProps {
  readonly attention: CollectionsAttention;
  /** Customers still owing money, for the follow up menu on a missed promise. */
  readonly customers: readonly FollowUpCustomer[];
  readonly today: string;
  readonly canApprove: boolean;
  readonly canManage: boolean;
  readonly canRecord: boolean;
}

function InvoiceLink({ number }: { readonly number: string }) {
  return (
    <Link href={routes.invoice(number)} className="font-medium whitespace-nowrap text-fg-link underline">
      {number}
    </Link>
  );
}

function CustomerLink({ id, name }: { readonly id: string; readonly name: string }) {
  return (
    <Link href={routes.customer(id)} className="font-semibold text-fg hover:underline">
      {name}
    </Link>
  );
}

function WriteOffsWaiting({
  rows,
  canApprove,
}: {
  readonly rows: CollectionsAttention['writeOffsWaiting'];
  readonly canApprove: boolean;
}) {
  return (
    <Panel
      title="Waiting for your approval"
      action={<span className="text-xs text-fg-muted">Write offs above someone&apos;s limit</span>}
    >
      <ul
        id={ATTENTION_ANCHORS.writeOffs}
        className="flex scroll-mt-24 flex-col divide-y divide-border-subtle"
        data-testid="write-offs-waiting"
      >
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
            data-testid="write-off-waiting"
          >
            <div className="flex min-w-0 flex-col gap-0.5 text-sm">
              <span>
                <CustomerLink id={row.customerId} name={row.customerName} /> ·{' '}
                <InvoiceLink number={row.invoiceNumber} />
              </span>
              <span className="text-fg-secondary">
                Write off <strong className="tabular-nums text-fg">{formatCents(row.amountCents)}</strong> on{' '}
                {formatIsoDate(row.date)}
                {row.askedBy ? `, asked by ${row.askedBy}` : ''}.
              </span>
              <span className="text-xs text-fg-muted">Why: {row.reason}</span>
            </div>
            {canApprove ? (
              <div className="flex shrink-0 gap-2">
                <RowAction
                  label="Approve"
                  confirm="Approve this write off?"
                  description={`${formatCents(row.amountCents)} counts as bad debt and comes off ${row.invoiceNumber}.`}
                  run={() => decideWriteOffAction({ id: row.id, approve: true })}
                  testId="approve-write-off"
                />
                <RowAction
                  label="Turn down"
                  confirm="Turn down this write off?"
                  description={`Nothing is written off. ${row.invoiceNumber} stays due.`}
                  run={() => decideWriteOffAction({ id: row.id, approve: false })}
                  destructive
                  testId="decline-write-off"
                />
              </div>
            ) : (
              <Badge tone="warning">Waiting for an owner or admin</Badge>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function PromisesMissed({
  rows,
  customers,
  today,
  canManage,
  canRecord,
}: {
  readonly rows: CollectionsAttention['promisesMissed'];
  readonly customers: ReadonlyMap<string, FollowUpCustomer>;
  readonly today: string;
  readonly canManage: boolean;
  readonly canRecord: boolean;
}) {
  return (
    <Panel
      title="Missed promises"
      action={<span className="text-xs text-fg-muted">Last 30 days. Reminders started again.</span>}
    >
      <ul
        id={ATTENTION_ANCHORS.promises}
        className="flex scroll-mt-24 flex-col divide-y divide-border-subtle"
        data-testid="promises-missed"
      >
        {rows.map((row) => {
          const customer = customers.get(row.customerId);
          return (
            <li
              key={row.id}
              className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
              data-testid="promise-missed"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <CustomerLink id={row.customerId} name={row.customerName} />
                  <span className="text-fg-secondary">
                    Promised to pay{' '}
                    {row.amountCents ? (
                      <strong className="tabular-nums text-fg">{formatCents(row.amountCents)}</strong>
                    ) : (
                      'all of it'
                    )}{' '}
                    by {formatIsoDate(row.promisedDate)}. The money did not come in.
                  </span>
                  {row.note ? <span className="text-xs text-fg-muted">{row.note}</span> : null}
                  {row.invoiceNumbers.length > 0 ? (
                    <span className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                      For{' '}
                      {row.invoiceNumbers.map((number) => (
                        <InvoiceLink key={number} number={number} />
                      ))}
                    </span>
                  ) : null}
                </div>
                <Badge tone={customer ? 'danger' : 'success'}>
                  {customer ? 'Still owes money' : 'Paid since'}
                </Badge>
              </div>
              {customer ? (
                <div className="flex flex-wrap items-center gap-3">
                  {canManage ? <FollowUpActions customer={customer} today={today} /> : null}
                  {canRecord ? (
                    <Link
                      href={`${routes.newPayment()}?customer=${row.customerId}`}
                      className="text-sm text-fg-link underline"
                    >
                      They paid? Record the payment
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function DisputesOpen({ rows }: { readonly rows: CollectionsAttention['disputesOpen'] }) {
  return (
    <Panel
      title="Open disputes"
      action={<span className="text-xs text-fg-muted">Settle them on the invoice</span>}
    >
      <ul
        id={ATTENTION_ANCHORS.disputes}
        className="flex scroll-mt-24 flex-col divide-y divide-border-subtle"
        data-testid="disputes-open"
      >
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span>
                <CustomerLink id={row.customerId} name={row.customerName} /> ·{' '}
                <InvoiceLink number={row.invoiceNumber} />
              </span>
              <span className="text-fg-secondary">
                <strong className="tabular-nums text-fg">{formatCents(row.amountCents)}</strong> of{' '}
                {row.lineDescription}, since {formatIsoDate(row.openedOn)}.
              </span>
              <span className="text-xs text-fg-muted">Why: {row.reason}</span>
            </div>
            <Link
              href={routes.invoice(row.invoiceNumber)}
              className="shrink-0 text-sm text-fg-link underline"
            >
              Settle it on {row.invoiceNumber}
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function AttentionPanels({
  attention,
  customers,
  today,
  canApprove,
  canManage,
  canRecord,
}: AttentionPanelsProps) {
  const byCustomer = new Map(customers.map((row) => [row.customerId, row]));
  return (
    <>
      {attention.writeOffsWaiting.length > 0 ? (
        <WriteOffsWaiting rows={attention.writeOffsWaiting} canApprove={canApprove} />
      ) : null}
      {attention.promisesMissed.length > 0 ? (
        <PromisesMissed
          rows={attention.promisesMissed}
          customers={byCustomer}
          today={today}
          canManage={canManage}
          canRecord={canRecord}
        />
      ) : null}
      {attention.disputesOpen.length > 0 ? <DisputesOpen rows={attention.disputesOpen} /> : null}
    </>
  );
}

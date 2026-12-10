'use client';
/**
 * The aging table by customer (SPEC 6 `/collections`): Current, 1 to 30, 31 to 60, 61 to 90, Over
 * 90, In dispute, Credits, Total, the oldest invoice, the last reminder and any promise. Click a
 * cell to see the invoices behind it; click the name to open all of them.
 */
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { AGING_BUCKETS, type AgingBucket } from '@/lib/calc/aging';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import type { AgingCustomer, BucketCents } from '@/server/domain/aging-reads';
import { BUCKET_SWATCH, bucketTitle } from './aging-bar';
import { FollowUpActions } from './follow-up-actions';

const SHORT: Readonly<Record<AgingBucket, string>> = {
  current: 'Current',
  d1_30: '1 to 30',
  d31_60: '31 to 60',
  d61_90: '61 to 90',
  over90: 'Over 90',
};

const money = (cents: string) =>
  BigInt(cents) === BigInt(0) ? <span className="text-fg-muted">0</span> : formatCents(cents);

export function AgingTable({
  customers,
  totals,
  inDisputeCents,
  creditsCents,
  totalCents,
  today,
  asOf,
  canManage,
}: {
  readonly customers: readonly AgingCustomer[];
  readonly totals: BucketCents;
  readonly inDisputeCents: string;
  readonly creditsCents: string;
  readonly totalCents: string;
  readonly today: string;
  readonly asOf: string;
  readonly canManage: boolean;
}) {
  const [open, setOpen] = useState<{ customerId: string; bucket: AgingBucket | 'all' } | null>(null);
  const toggle = (customerId: string, bucket: AgingBucket | 'all') =>
    setOpen((current) =>
      current && current.customerId === customerId && current.bucket === bucket
        ? null
        : { customerId, bucket },
    );
  return (
    <div className="overflow-x-auto" data-testid="aging-table">
      <table className="w-full min-w-[960px] border-collapse text-sm">
        <caption className="sr-only">Money owed to you by age, as of {formatIsoDate(asOf)}</caption>
        <thead>
          <tr className="border-b border-border-subtle text-left text-xs text-fg-secondary">
            <th scope="col" className="px-4 py-2 font-medium">
              Customer
            </th>
            {AGING_BUCKETS.map((bucket) => (
              <th key={bucket} scope="col" className="px-3 py-2 text-right font-medium whitespace-nowrap">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className={cn('size-2 rounded-full', BUCKET_SWATCH[bucket])} />
                  {SHORT[bucket]}
                </span>
              </th>
            ))}
            <th scope="col" className="px-3 py-2 text-right font-medium">
              In dispute
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Credits
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Total
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Follow up
            </th>
          </tr>
        </thead>
        <tbody>
          {customers.map((row) => {
            const expanded = open?.customerId === row.customerId;
            const shown = expanded
              ? row.invoices.filter((invoice) => open.bucket === 'all' || invoice.bucket === open.bucket)
              : [];
            return (
              <Fragment key={row.customerId}>
                <tr
                  className={cn(
                    'border-b border-border-subtle align-top hover:bg-hover/50',
                    expanded && 'bg-hover/40',
                  )}
                  data-testid="aging-row"
                >
                  <th scope="row" className="px-4 py-2.5 text-left font-normal">
                    <button
                      type="button"
                      onClick={() => toggle(row.customerId, 'all')}
                      className="group inline-flex items-center gap-1 text-left font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                      aria-expanded={expanded && open.bucket === 'all'}
                    >
                      <ChevronRight
                        aria-hidden
                        className={cn(
                          'size-4 text-fg-muted transition-transform motion-reduce:transition-none',
                          expanded && 'rotate-90',
                        )}
                      />
                      {row.name}
                    </button>
                    <span className="block pl-5 text-xs text-fg-muted">
                      {row.oldestDaysPastDue
                        ? `Oldest ${row.oldestNumber}, ${row.oldestDaysPastDue} days late`
                        : 'Nothing late'}
                      {row.lastReminderOn ? ` · reminded ${formatIsoDate(row.lastReminderOn)}` : ''}
                    </span>
                    {row.promise ? (
                      <span className="mt-1 block pl-5">
                        <Badge tone="info">Promised by {formatIsoDate(row.promise.promisedDate)}</Badge>
                      </span>
                    ) : null}
                  </th>
                  {AGING_BUCKETS.map((bucket) => (
                    <td key={bucket} className="px-3 py-2.5 text-right tabular-nums">
                      {BigInt(row.buckets[bucket]) === BigInt(0) ? (
                        <span className="text-fg-muted">0</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggle(row.customerId, bucket)}
                          aria-expanded={expanded && open.bucket === bucket}
                          aria-label={`${row.name}, ${bucketTitle(bucket)}: ${formatCents(row.buckets[bucket])}. Show the invoices.`}
                          className={cn(
                            'rounded px-1 font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus',
                            bucket === 'over90' || bucket === 'd61_90'
                              ? 'text-danger-text'
                              : bucket === 'current'
                                ? 'text-fg'
                                : 'text-warning-text',
                          )}
                        >
                          {formatCents(row.buckets[bucket])}
                        </button>
                      )}
                    </td>
                  ))}
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(row.inDisputeCents)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {BigInt(row.creditsCents) > BigInt(0) ? (
                      `(${formatCents(row.creditsCents)})`
                    ) : (
                      <span className="text-fg-muted">0</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                    {formatCents(row.totalCents)}
                  </td>
                  <td className="px-3 py-2">
                    {canManage ? <FollowUpActions compact customer={row} today={today} asOf={asOf} /> : null}
                  </td>
                </tr>
                {expanded ? (
                  <tr className="border-b border-border-subtle bg-sunken/60">
                    <td colSpan={10} className="px-4 py-3">
                      <div className="flex flex-col gap-2">
                        <p className="text-xs font-medium text-fg-secondary">
                          {open.bucket === 'all'
                            ? `Everything open for ${row.name}`
                            : `${row.name}, ${bucketTitle(open.bucket).toLowerCase()}`}
                        </p>
                        {shown.length === 0 ? (
                          <p className="text-sm text-fg-muted">No invoices here.</p>
                        ) : (
                          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                            {shown.map((invoice) => (
                              <li key={invoice.id}>
                                <Link
                                  href={`/invoices/${encodeURIComponent(invoice.number ?? invoice.id)}`}
                                  className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-panel px-3 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                                >
                                  <span>
                                    <span className="block font-medium tabular-nums">{invoice.number}</span>
                                    <span className="block text-xs text-fg-muted">
                                      Due {formatIsoDate(invoice.dueDate ?? invoice.issueDate)}
                                      {invoice.daysPastDue > 0 ? `, ${invoice.daysPastDue} days late` : ''}
                                    </span>
                                    {BigInt(invoice.disputedCents) > BigInt(0) ? (
                                      <span className="block text-xs font-medium text-warning-text">
                                        {formatCents(invoice.disputedCents)} in dispute
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="font-semibold tabular-nums">
                                    {formatCents(invoice.balanceCents)}
                                  </span>
                                </Link>
                              </li>
                            ))}
                          </ul>
                        )}
                        {open.bucket === 'all' && row.credits.length > 0 ? (
                          <p className="text-xs text-fg-secondary">
                            Credits:{' '}
                            {row.credits.map((credit) => (
                              <Link
                                key={credit.id}
                                href={
                                  credit.kind === 'credit_note'
                                    ? `/invoices/${encodeURIComponent(credit.number ?? credit.id)}`
                                    : `/payments/${encodeURIComponent(credit.number ?? credit.id)}`
                                }
                                className="mr-3 underline"
                              >
                                {credit.number} {formatCents(credit.leftCents)}
                              </Link>
                            ))}
                          </p>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-border-strong font-semibold">
            <th scope="row" className="px-4 py-2.5 text-left">
              Total
            </th>
            {AGING_BUCKETS.map((bucket) => (
              <td
                key={bucket}
                className="px-3 py-2.5 text-right tabular-nums"
                data-testid={`total-${bucket}`}
              >
                {formatCents(totals[bucket])}
              </td>
            ))}
            <td className="px-3 py-2.5 text-right tabular-nums">{formatCents(inDisputeCents)}</td>
            <td className="px-3 py-2.5 text-right tabular-nums">
              {BigInt(creditsCents) > BigInt(0) ? `(${formatCents(creditsCents)})` : formatCents(0)}
            </td>
            <td className="px-3 py-2.5 text-right tabular-nums" data-testid="aging-total">
              {formatCents(totalCents)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

'use client';

/**
 * Open orders: every shipment order not shipped yet, its parts (they add up to it) and the age of
 * the ones nothing holds back. Every number opens its orders.
 */
import * as React from 'react';
import Link from 'next/link';
import { EmptyNote, Meter } from '@kitstak/ui/dashboard';
import { cn } from '@/lib/utils';
import type { LiveDashboard, Metric } from '@/server/repositories/dashboard-live';
import { nonZeroMetrics, openOrderRows } from './dashboard-cards';
import { Panel, ROW_LINK, fmt } from './panel';

const OLDEST_LABEL = '7+ days old';

/** Open orders by order age: one meter per bucket, each a drilldown. */
function OpenOrdersAge({ buckets, title }: { readonly buckets: readonly Metric[]; readonly title: string }) {
  const shown = nonZeroMetrics(buckets);
  if (shown.length === 0) return null;
  const max = Math.max(...shown.map((b) => b.count));
  return (
    <section aria-label={title} className="mt-3 border-t border-border pt-3" data-testid="unfulfilled-age">
      <h3 className="mb-1.5 text-xs font-semibold text-secondary">{title}</h3>
      <ul className="flex flex-col gap-0.5">
        {shown.map((b) => (
          <li key={b.label}>
            <Link
              href={b.href}
              className={cn(
                'group -mx-1 grid grid-cols-[96px_1fr_44px] items-center gap-2 px-1 py-1',
                ROW_LINK,
              )}
              aria-label={`${b.label}: ${b.count} orders`}
            >
              <span className="text-xs text-secondary group-hover:text-foreground">{b.label}</span>
              <Meter
                value={Math.max(b.count / max, 0.03)}
                label={`${b.label}: ${fmt(b.count)} orders`}
                tone={b.label === OLDEST_LABEL ? 'caution' : 'data'}
              />
              <span className="text-right text-sm font-semibold tabular-nums text-foreground">
                {fmt(b.count)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface CountRowProps {
  readonly label: string;
  readonly count: number;
  readonly packQty: number;
  readonly href: string;
  readonly testId?: string;
}

function CountRow({ label, count, packQty, href, testId }: CountRowProps) {
  return (
    <tr className="border-t border-border">
      <td className="py-1.5 font-medium">{label}</td>
      <td className="py-1.5 text-right tabular-nums">
        <Link className="font-semibold text-foreground hover:underline" href={href} data-testid={testId}>
          {fmt(count)}
        </Link>
      </td>
      <td className="py-1.5 text-right tabular-nums text-secondary">{fmt(packQty)}</td>
    </tr>
  );
}

export function UnfulfilledCard({ data }: { readonly data: LiveDashboard }) {
  const total = data.backlogTotal;
  const rows = openOrderRows(data);
  if (total.count === 0)
    return (
      <Panel title="Open orders">
        <EmptyNote action={{ label: 'Shipment orders', href: '/orders' }}>
          No open orders in this selection.
        </EmptyNote>
      </Panel>
    );
  const hasHeld = rows.some((row) => row.key === 'held');
  return (
    <Panel title="Open orders">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-2xs text-faint">
            <th className="py-1 font-semibold">
              <span className="sr-only">State</span>
            </th>
            <th className="py-1 text-right font-semibold">Orders</th>
            <th className="py-1 text-right font-semibold">Pack qty</th>
          </tr>
        </thead>
        <tbody>
          {/* One state holds every open order: its row already is the total. */}
          {rows.length > 1 ? (
            <CountRow
              label="All open orders"
              count={total.count}
              packQty={total.packQty ?? 0}
              href={total.href}
              testId="open-orders-total"
            />
          ) : null}
          {rows.map(({ key, ...row }) => (
            <CountRow key={key} {...row} />
          ))}
        </tbody>
      </table>
      <OpenOrdersAge
        buckets={data.unfulfilledAge ?? []}
        title={hasHeld ? 'Not started and in progress, by order age' : 'By order age'}
      />
    </Panel>
  );
}

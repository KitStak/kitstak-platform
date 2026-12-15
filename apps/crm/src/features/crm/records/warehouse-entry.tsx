'use client';
/**
 * A warehouse (WMS) order in CRM activity: the record timeline (account 360) and the item panel
 * Activity log (deals and accounts). Read only; the order number opens the order in the WMS.
 */
import { ExternalLink, Warehouse } from 'lucide-react';
import { labelColorStyle, type LabelColor } from '@/components/ui';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import { carrierLine, formatLabelCost, storeOrderLabel, warehouseHeadline } from '../lib/wms-activity';

function statusColor(status: string): LabelColor {
  if (status === 'Delivered' || status === 'Shipped') return 'green';
  if (status === 'Partially Shipped') return 'teal';
  if (status === 'Cancelled') return 'gray';
  return 'blue';
}

/** Round warehouse marker, the same size as the timeline and activity icons. */
export function WarehouseMark({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={
        className ??
        'relative z-[1] flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-primary-text ring-4 ring-[var(--surface-panel)]'
      }
    >
      <Warehouse className="size-4" />
    </span>
  );
}

/** "SO000006 shipped" linking to the order in the WMS (new tab). */
export function WarehouseHeadline({
  order,
  className,
}: {
  readonly order: WmsOrderActivityDto;
  readonly className?: string;
}) {
  return (
    <a
      href={order.url}
      target="_blank"
      rel="noreferrer"
      title="Open in WMS"
      data-testid="crm-wms-order-link"
      className={
        className ??
        'inline-flex min-w-0 items-center gap-1 truncate rounded-sm text-base font-medium text-fg outline-none hover:text-primary-text hover:underline focus-visible:outline-2 focus-visible:outline-focus'
      }
    >
      <span className="truncate">{warehouseHeadline(order)}</span>
      <ExternalLink aria-hidden className="size-3.5 shrink-0 text-icon" />
      <span className="sr-only">(opens in WMS)</span>
    </a>
  );
}

/** Source, status, carrier, tracking and (when the caller may see it) label cost of an order. */
export function WarehouseDetails({ order }: { readonly order: WmsOrderActivityDto }) {
  const store = storeOrderLabel(order);
  const carrier = carrierLine(order);
  return (
    <div
      className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary"
      data-testid="crm-wms-order-details"
    >
      <span className="font-semibold text-primary-text">Warehouse</span>
      <span
        style={labelColorStyle(statusColor(order.status))}
        className="inline-flex h-[18px] items-center rounded-sm bg-[var(--lc-subtle)] px-1.5 font-semibold text-[var(--lc-text)]"
      >
        {order.status}
      </span>
      {order.confirmedAt ? (
        <time dateTime={order.confirmedAt}>Confirmed {order.confirmedAt.slice(0, 10)}</time>
      ) : null}
      {store ? <span>{store}</span> : null}
      {carrier ? <span>{carrier}</span> : null}
      {order.tracking.map((tracking) =>
        tracking.url ? (
          <a
            key={tracking.number}
            href={tracking.url}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm font-medium text-primary-text tabular-nums hover:underline focus-visible:outline-2 focus-visible:outline-focus"
            title="Track package"
          >
            {tracking.number}
          </a>
        ) : (
          <span key={tracking.number} className="tabular-nums">
            {tracking.number}
          </span>
        ),
      )}
      {/* Absent when the caller may not see carrier cost; null when the warehouse does not pay. */}
      {typeof order.labelCost === 'number' ? (
        <span className="tabular-nums">Label {formatLabelCost(order.labelCost, order.currency)}</span>
      ) : null}
    </div>
  );
}

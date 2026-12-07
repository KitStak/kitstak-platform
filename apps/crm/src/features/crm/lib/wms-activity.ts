/** Warehouse (WMS) entries in CRM activity: wording and merging. Pure. */
import type { TimelineEntryDto } from '@/server/services/crm-contracts';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';

/** "SO000006 shipped", "New order SO000007": what the order's latest event was. */
export function warehouseHeadline(
  order: Pick<WmsOrderActivityDto, 'code' | 'deliveredAt' | 'shippedAt' | 'cancelledAt'>,
): string {
  if (order.deliveredAt) return `${order.code} delivered`;
  if (order.shippedAt) return `${order.code} shipped`;
  if (order.cancelledAt) return `${order.code} cancelled`;
  return `New order ${order.code}`;
}

/** "Shopify order #1001", or null when the order did not come from a store. */
export function storeOrderLabel(
  order: Pick<WmsOrderActivityDto, 'storeOrderNumber' | 'storeName' | 'channel'>,
): string | null {
  if (!order.storeOrderNumber) return null;
  const source = order.channel && order.channel.toLowerCase() !== 'manual' ? order.channel : order.storeName;
  return source ? `${source} order ${order.storeOrderNumber}` : `Store order ${order.storeOrderNumber}`;
}

/** "$13.70": label costs keep their cents. */
export function formatLabelCost(value: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/** "USPS Priority Mail", "UPS", or null. */
export function carrierLine(order: Pick<WmsOrderActivityDto, 'carrier' | 'service'>): string | null {
  const parts = [order.carrier, order.service].filter((part): part is string => Boolean(part));
  if (parts.length === 2 && parts[1]?.toLowerCase().startsWith(parts[0]?.toLowerCase() ?? ''))
    return parts[1];
  return parts.length ? parts.join(' ') : null;
}

export type RecordTimelineRow =
  | { readonly type: 'crm'; readonly key: string; readonly entry: TimelineEntryDto }
  | { readonly type: 'warehouse'; readonly key: string; readonly order: WmsOrderActivityDto };

/**
 * The record timeline with warehouse orders woven into its history: upcoming CRM entries stay
 * first in their order, then CRM history and orders newest first. Both inputs come sorted
 * (CRM history newest first, orders newest first).
 */
export function mergeWarehouseTimeline(
  entries: readonly TimelineEntryDto[],
  orders: readonly WmsOrderActivityDto[],
): RecordTimelineRow[] {
  const rows: RecordTimelineRow[] = [];
  const history: TimelineEntryDto[] = [];
  for (const entry of entries) {
    if (entry.upcoming) rows.push({ type: 'crm', key: entry.id, entry });
    else history.push(entry);
  }
  let i = 0;
  let j = 0;
  while (i < history.length || j < orders.length) {
    const entry = history[i];
    const order = orders[j];
    if (entry && (!order || entry.at >= order.at)) {
      rows.push({ type: 'crm', key: entry.id, entry });
      i += 1;
    } else if (order) {
      rows.push({ type: 'warehouse', key: `wms:${order.id}`, order });
      j += 1;
    }
  }
  return rows;
}

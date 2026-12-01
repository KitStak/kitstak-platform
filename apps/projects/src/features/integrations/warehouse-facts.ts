/**
 * The warehouse numbers on the Client 360 card. Orders go out and receipts come in, so each has its own
 * fact and its own words; a fact at zero is not drawn (docs/design/UI-NOISE.md rule 4).
 */
import { formatRelative } from '@/lib/dates';
import type { Customer360 } from '@/server/integrations/customer360';

export interface WarehouseFact {
  readonly id: 'skus' | 'open-orders' | 'open-receipts' | 'shipped' | 'exceptions';
  readonly label: string;
  readonly value: number;
  readonly hint?: string;
  readonly href: string;
}

type Warehouse = NonNullable<Customer360['wms']>;

export function warehouseFacts(wms: Pick<Warehouse, 'skusReceived30' | 'receivedUrl' | 'openOrders' | 'ordersUrl' | 'openReceipts' | 'receiptsUrl' | 'shippedLast7' | 'lastShippedAt' | 'shippedUrl' | 'exceptions' | 'exceptionsUrl'>): readonly WarehouseFact[] {
  const facts: readonly WarehouseFact[] = [
    { id: 'open-orders', label: 'Open orders', value: wms.openOrders, hint: 'Not shipped yet', href: wms.ordersUrl },
    { id: 'open-receipts', label: 'Open receipts', value: wms.openReceipts, hint: 'On the way in', href: wms.receiptsUrl },
    { id: 'shipped', label: 'Shipped, 7 days', value: wms.shippedLast7, hint: wms.lastShippedAt ? `Last ${formatRelative(wms.lastShippedAt)}` : undefined, href: wms.shippedUrl },
    { id: 'skus', label: 'SKUs received', value: wms.skusReceived30, hint: 'Last 30 days', href: wms.receivedUrl },
    { id: 'exceptions', label: 'Exceptions', value: wms.exceptions, hint: 'Shortages and holds', href: wms.exceptionsUrl },
  ];
  return facts.filter((fact) => fact.value > 0);
}

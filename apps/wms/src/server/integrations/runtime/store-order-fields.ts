/**
 * Order header fields taken from the store order on download: the money beyond the line prices
 * (shipping paid, discount, tax; F-50), so the WMS order total matches the store, and the
 * customer's shipping method with the carrier service the connection maps it to (F-51).
 */
import { eq } from 'drizzle-orm';
import type { ChannelSettings } from '@/lib/domain-types';
import type { AppDb } from '@/server/api/db';
import * as s from '@/server/db/schema';
import type { ChannelOrder } from '../channel-adapter';

const money = (n: number | undefined): number | undefined =>
  n === undefined || !Number.isFinite(n)
    ? undefined
    : Math.min(1_000_000, Math.max(0, Math.round(n * 100) / 100));

/** Store shipping paid, discount and tax for the order header; fields the adapter does not know are left out. */
export function storeMoney(o: Pick<ChannelOrder, 'shippingAmount' | 'discountAmount' | 'taxAmount'>): {
  shippingPaid?: number;
  discount?: number;
  taxAmount?: number;
} {
  const shippingPaid = money(o.shippingAmount);
  const discount = money(o.discountAmount);
  const taxAmount = money(o.taxAmount);
  return {
    ...(shippingPaid !== undefined ? { shippingPaid } : {}),
    ...(discount !== undefined ? { discount } : {}),
    ...(taxAmount !== undefined ? { taxAmount } : {}),
  };
}

export interface StoreShipping {
  readonly requestedShippingOption: string | null;
  readonly carrier?: string;
  readonly shippingService?: string;
  readonly carrierConnectionId?: string;
  readonly carrierServiceId?: string;
  /** Why a mapped method could not be applied, for the order note. */
  readonly problem?: string;
}

/**
 * The store shipping method as the order's requested option, plus the carrier service the
 * connection's Shipping methods mapping names for it (case-insensitive). The service is applied
 * only while it and its carrier account are active and the account ships from the order's
 * warehouse; otherwise the order keeps the requested option and says why in its note.
 */
export async function storeShipping(
  db: AppDb,
  settings: ChannelSettings,
  o: Pick<ChannelOrder, 'shippingMethod'>,
  warehouseId: string,
): Promise<StoreShipping> {
  const method = o.shippingMethod?.trim().slice(0, 200) || null;
  if (!method) return { requestedShippingOption: null };
  const key = method.toLowerCase();
  const map = settings.orders.shippingMethods.find((m) => m.storeMethod.trim().toLowerCase() === key);
  if (!map) return { requestedShippingOption: method };
  const cs = s.carrierServices;
  const cc = s.carrierConnections;
  const row = (
    await db
      .select({
        serviceName: cs.name,
        carrierCode: cs.carrierCode,
        serviceActive: cs.isActive,
        connectionId: cc.id,
        connectionActive: cc.isActive,
        warehouseId: cc.warehouseId,
      })
      .from(cs)
      .innerJoin(cc, eq(cc.id, cs.connectionId))
      .where(eq(cs.id, map.carrierServiceId))
      .limit(1)
  )[0];
  if (!row || !row.serviceActive || !row.connectionActive)
    return {
      requestedShippingOption: method,
      problem: `Shipping method "${method}" is mapped to a carrier service that is no longer active. Choose the service on the order.`,
    };
  if (row.warehouseId !== warehouseId)
    return {
      requestedShippingOption: method,
      problem: `Shipping method "${method}" is mapped to ${row.serviceName}, which does not ship from this order's warehouse. Choose the service on the order.`,
    };
  return {
    requestedShippingOption: method,
    carrier: row.carrierCode,
    shippingService: row.serviceName,
    carrierConnectionId: row.connectionId,
    carrierServiceId: map.carrierServiceId,
  };
}

/**
 * Order header fields taken from the store order on download: the money beyond the line prices
 * (shipping paid, discount, tax; F-50), so the WMS order total matches the store.
 */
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

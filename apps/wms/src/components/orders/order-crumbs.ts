import type { Crumb } from '@/components/layout/breadcrumbs';

/**
 * Breadcrumbs for outbound order records. The section names have no page, so the shared
 * Breadcrumbs draws only the parent list and the record.
 */
export const OUTBOUND_ROOT: readonly Crumb[] = [{ label: 'Fulfillment' }, { label: 'Outbound' }];

export function orderCrumbs(...rest: readonly (Crumb | string)[]): readonly Crumb[] {
  return [...OUTBOUND_ROOT, ...rest.map((c) => (typeof c === 'string' ? { label: c } : c))];
}

/** List a detail page belongs to (closed orders live on Shipped and canceled). */
export function orderListCrumb(status: string): Crumb {
  return ['Shipped', 'Delivered', 'Cancelled'].includes(status)
    ? { label: 'Shipped and canceled orders', href: '/orders/shipped' }
    : { label: 'Shipment orders', href: '/orders' };
}

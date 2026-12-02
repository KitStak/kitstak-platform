import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og-image';

export const alt = 'KitStak WMS. Inventory management for stock, orders and fulfillment.';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({
    brand: 'kitstak',
    app: { id: 'wms', name: 'KitStak WMS' },
    promise: 'Inventory management for stock, orders and fulfillment.',
    address: 'kitstak.com/wms',
  });
}

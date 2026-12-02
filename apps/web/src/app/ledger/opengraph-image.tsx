import { isAppLive } from '@/components/site-links';
import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og-image';

export const alt = `KitStak Ledger. Invoices, collections, bills and month-end close.${isAppLive('ledger') ? '' : ' Coming soon.'}`;
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({
    brand: 'kitstak',
    app: { id: 'ledger', name: 'KitStak Ledger' },
    promise: 'Invoices, collections, bills and month-end close.',
    address: 'kitstak.com/ledger',
  });
}

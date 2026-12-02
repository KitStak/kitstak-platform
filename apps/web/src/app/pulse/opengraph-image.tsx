import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from '@/lib/og-image';

export const alt = 'KitStak Pulse. Job profitability by job, client and service.';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({ brand: 'pulse', promise: 'Job profitability by job, client and service.', address: 'kitstak.com/pulse' });
}

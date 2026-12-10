import { OG_CONTENT_TYPE, OG_SIZE, SITE_CARD, ogImage } from '@/lib/og-image';

export const alt = SITE_CARD.alt;
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return ogImage({ brand: 'kitstak', promise: 'The whole operation on one stack.', address: 'kitstak.com' });
}

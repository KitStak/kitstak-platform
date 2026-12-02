import type { Metadata } from 'next';
import { KiosksPage } from '@/features/clock/kiosks-page';

export const metadata: Metadata = { title: 'Time clocks' };

export default function Page() {
  return <KiosksPage />;
}

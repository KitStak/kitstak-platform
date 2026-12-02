import type { Metadata } from 'next';
import { PhoneClockPage } from '@/features/clock/phone-clock-page';

export const metadata: Metadata = { title: 'Phone clock' };

export default function Page() {
  return <PhoneClockPage />;
}

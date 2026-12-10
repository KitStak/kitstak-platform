import type { Metadata } from 'next';
import { TodayPage } from '@/features/clock/today-page';

export const metadata: Metadata = { title: 'Today' };

export default function Page() {
  return <TodayPage />;
}

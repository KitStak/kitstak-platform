import type { Metadata } from 'next';
import { HomePage } from '@/features/clock/home-page';

export const metadata: Metadata = { title: 'Home' };

export default function Page() {
  return <HomePage />;
}

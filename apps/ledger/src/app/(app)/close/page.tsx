import type { Metadata } from 'next';
import { CloseOverviewPage } from '@/features/close/close-overview';

export const metadata: Metadata = { title: 'Close' };

export default async function RoutePage() {
  return <CloseOverviewPage />;
}

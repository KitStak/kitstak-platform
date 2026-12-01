import type { Metadata } from 'next';
import { RequestsPage } from '@/features/schedule/requests-page';

export const metadata: Metadata = { title: 'Shift requests' };

export default function Page() {
  return <RequestsPage />;
}

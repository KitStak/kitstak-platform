import type { Metadata } from 'next';
import { PacesPage } from '@/features/plan/paces-page';

export const metadata: Metadata = { title: 'Target paces' };

export default function Page() {
  return <PacesPage />;
}

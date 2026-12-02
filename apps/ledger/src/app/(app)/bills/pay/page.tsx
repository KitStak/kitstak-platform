import type { Metadata } from 'next';
import { PayBillsPage } from '@/features/bills/pay-page';

export const metadata: Metadata = { title: 'Pay bills' };

export default function Page() {
  return <PayBillsPage />;
}

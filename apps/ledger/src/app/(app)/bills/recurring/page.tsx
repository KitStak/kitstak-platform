import type { Metadata } from 'next';
import { RecurringBillsListPage } from '@/features/bills/recurring-bill-pages';

export const metadata: Metadata = { title: 'Recurring bills' };

export default async function Page() {
  return <RecurringBillsListPage />;
}

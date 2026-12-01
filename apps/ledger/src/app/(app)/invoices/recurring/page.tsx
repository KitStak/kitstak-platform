import type { Metadata } from 'next';
import { RecurringListPage } from '@/features/invoices/recurring-pages';

export const metadata: Metadata = { title: 'Recurring invoices' };

export default async function Page() {
  return <RecurringListPage />;
}

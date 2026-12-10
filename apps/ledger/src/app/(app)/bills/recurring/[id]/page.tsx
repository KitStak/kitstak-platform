import type { Metadata } from 'next';
import { RecurringBillPage } from '@/features/bills/recurring-bill-pages';

export const metadata: Metadata = { title: 'Recurring bill' };

export default async function Page({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const { id } = await params;
  return <RecurringBillPage id={decodeURIComponent(id)} />;
}

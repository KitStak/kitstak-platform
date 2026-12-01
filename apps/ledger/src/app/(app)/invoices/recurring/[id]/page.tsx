import type { Metadata } from 'next';
import { RecurringPage } from '@/features/invoices/recurring-pages';

export const metadata: Metadata = { title: 'Recurring invoice' };

export default async function Page({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const { id } = await params;
  return <RecurringPage id={decodeURIComponent(id)} />;
}

import type { Metadata } from 'next';
import { PaymentPage } from '@/features/payments/payments-pages';

export const metadata: Metadata = { title: 'Payment' };

export default async function Page({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const { id } = await params;
  return <PaymentPage refValue={decodeURIComponent(id)} />;
}

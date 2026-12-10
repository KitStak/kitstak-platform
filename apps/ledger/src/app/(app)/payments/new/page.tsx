import type { Metadata } from 'next';
import { NewPaymentPage } from '@/features/payments/payments-pages';

export const metadata: Metadata = { title: 'Record payment' };

const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return <NewPaymentPage customer={one(params.customer)} invoice={one(params.invoice)} />;
}

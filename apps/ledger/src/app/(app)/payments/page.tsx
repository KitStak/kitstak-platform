import type { Metadata } from 'next';
import { PaymentsPage } from '@/features/payments/payments-pages';

export const metadata: Metadata = { title: 'Payments' };

const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return <PaymentsPage tab={one(params.tab)} q={one(params.q)} customer={one(params.customer)} />;
}

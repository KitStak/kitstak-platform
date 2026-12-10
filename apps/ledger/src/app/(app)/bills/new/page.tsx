import type { Metadata } from 'next';
import { NewBillPage } from '@/features/bills/bill-page';

export const metadata: Metadata = { title: 'New bill' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { vendor } = await searchParams;
  return <NewBillPage vendor={typeof vendor === 'string' ? vendor : undefined} />;
}

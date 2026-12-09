import type { Metadata } from 'next';
import { BillsPage } from '@/features/bills/bills-page';

export const metadata: Metadata = { title: 'Bills' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab, q, vendor } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  return <BillsPage tab={one(tab)} q={one(q)} vendor={one(vendor)} />;
}

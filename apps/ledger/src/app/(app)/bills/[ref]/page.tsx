import type { Metadata } from 'next';
import { BillPage } from '@/features/bills/bill-page';

export const metadata: Metadata = { title: 'Bill' };

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly ref: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ ref }, { edit }] = await Promise.all([params, searchParams]);
  return <BillPage refValue={ref} edit={edit === '1'} />;
}

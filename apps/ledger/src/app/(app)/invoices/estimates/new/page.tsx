import type { Metadata } from 'next';
import { NewEstimatePage } from '@/features/invoices/estimate-pages';

export const metadata: Metadata = { title: 'New estimate' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customer } = await searchParams;
  return <NewEstimatePage customer={typeof customer === 'string' ? customer : undefined} />;
}

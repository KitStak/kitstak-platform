import type { Metadata } from 'next';
import { EstimateListPage } from '@/features/invoices/estimate-pages';

export const metadata: Metadata = { title: 'Estimates' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab } = await searchParams;
  return <EstimateListPage tab={typeof tab === 'string' ? tab : undefined} />;
}

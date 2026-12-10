import type { Metadata } from 'next';
import { InvoicePage } from '@/features/invoices/invoice-page';

export const metadata: Metadata = { title: 'Invoice' };

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly ref: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ ref }, query] = await Promise.all([params, searchParams]);
  return <InvoicePage refValue={decodeURIComponent(ref)} edit={query.edit === '1'} />;
}

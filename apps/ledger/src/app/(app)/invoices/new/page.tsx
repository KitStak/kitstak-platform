import type { Metadata } from 'next';
import { NewInvoicePage } from '@/features/invoices/new-invoice-page';

export const metadata: Metadata = { title: 'New invoice' };

const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <NewInvoicePage
      kind={one(params.kind)}
      customer={one(params.customer)}
      copy={one(params.copy)}
      from={one(params.from)}
      program={one(params.program)}
      period={one(params.period)}
    />
  );
}

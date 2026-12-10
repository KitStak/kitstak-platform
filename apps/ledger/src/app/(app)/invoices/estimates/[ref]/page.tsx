import type { Metadata } from 'next';
import { EstimatePage } from '@/features/invoices/estimate-pages';

export const metadata: Metadata = { title: 'Estimate' };

export default async function Page({ params }: { readonly params: Promise<{ readonly ref: string }> }) {
  const { ref } = await params;
  return <EstimatePage reference={decodeURIComponent(ref)} />;
}

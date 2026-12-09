import type { Metadata } from 'next';
import { PayBackPage } from '@/features/expenses/pay-page';

export const metadata: Metadata = { title: 'Pay people back' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { pick } = await searchParams;
  const list = (Array.isArray(pick) ? pick : typeof pick === 'string' ? [pick] : [])
    .flatMap((value) => value.split(','))
    .slice(0, 200);
  return <PayBackPage pick={list} />;
}

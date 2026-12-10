import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CloseMonthPage } from '@/features/close/month-page';
import { parseMonth } from '@/features/close/months';

export const metadata: Metadata = { title: 'Close a month' };

export default async function RoutePage({
  params,
}: {
  readonly params: Promise<{ readonly month: string }>;
}) {
  const { month } = await params;
  if (!parseMonth(month)) notFound();
  return <CloseMonthPage month={month} />;
}

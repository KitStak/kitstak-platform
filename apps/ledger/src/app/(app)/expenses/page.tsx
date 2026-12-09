import type { Metadata } from 'next';
import { ExpensesPage } from '@/features/expenses/expenses-page';

export const metadata: Metadata = { title: 'Expenses' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab, q } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  return <ExpensesPage tab={one(tab)} q={one(q)} />;
}

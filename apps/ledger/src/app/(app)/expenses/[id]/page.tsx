import type { Metadata } from 'next';
import { ExpensePage } from '@/features/expenses/expense-page';

export const metadata: Metadata = { title: 'Expense' };

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly id: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, { edit }] = await Promise.all([params, searchParams]);
  return <ExpensePage refValue={id} edit={edit === '1'} />;
}

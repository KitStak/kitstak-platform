import type { Metadata } from 'next';
import { NewExpensePage } from '@/features/expenses/expense-page';
import { isIsoDate } from '@/lib/dates';
import { parseMoney } from '@/lib/money';

export const metadata: Metadata = { title: 'New expense' };

/** `?amount=&spentOn=&merchant=&from=` fill the form in from a card line on Bank. */
export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  const amount = one(query.amount);
  const spentOn = one(query.spentOn);
  const merchant = one(query.merchant)?.slice(0, 120);
  const from = one(query.from);
  const prefill = {
    ...(amount && parseMoney(amount) !== null ? { amount } : {}),
    ...(spentOn && isIsoDate(spentOn) ? { spentOn } : {}),
    ...(merchant ? { merchant } : {}),
    ...(from ? { paidFromAccountId: from } : {}),
  };
  return <NewExpensePage prefill={prefill} />;
}

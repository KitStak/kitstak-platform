import type { Metadata } from 'next';
import { BankPage } from '@/features/bank/bank-page';

export const metadata: Metadata = { title: 'Bank' };

/** `?import=<accountId>` opens Import a statement for that account (the command palette uses it). */
export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const importFor = typeof query.import === 'string' && query.import ? query.import : undefined;
  return <BankPage importFor={importFor} />;
}

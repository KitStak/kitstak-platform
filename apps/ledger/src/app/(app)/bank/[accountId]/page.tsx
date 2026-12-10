import type { Metadata } from 'next';
import { BankAccountPage } from '@/features/bank/account-page';

export const metadata: Metadata = { title: 'Bank account' };

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly accountId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ accountId }, query] = await Promise.all([params, searchParams]);
  const one = (value: string | string[] | undefined) =>
    typeof value === 'string' && value ? value : undefined;
  return (
    <BankAccountPage
      id={accountId}
      view={one(query.view)}
      from={one(query.from)}
      to={one(query.to)}
      q={one(query.q)}
    />
  );
}

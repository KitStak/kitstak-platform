import type { Metadata } from 'next';
import { ReconcilePage } from '@/features/bank/reconcile-page';

export const metadata: Metadata = { title: 'Reconcile' };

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
  return <ReconcilePage id={accountId} endDate={one(query.endDate)} endBalance={one(query.endBalance)} />;
}

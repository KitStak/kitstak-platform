import type { Metadata } from 'next';
import { TimeCardPage } from '@/features/clock/time-card-page';

export const metadata: Metadata = { title: 'Time card' };

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ personId: string }>;
  readonly searchParams: Promise<{ week?: string | string[] }>;
}) {
  const [{ personId }, { week }] = await Promise.all([params, searchParams]);
  return <TimeCardPage personId={personId} week={typeof week === 'string' ? week : null} />;
}

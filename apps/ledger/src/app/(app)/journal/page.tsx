import type { Metadata } from 'next';
import { JournalPage } from '@/features/journal/journal-pages';

export const metadata: Metadata = { title: 'Journal' };

const one = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return <JournalPage from={one(params.from)} to={one(params.to)} account={one(params.account)} />;
}

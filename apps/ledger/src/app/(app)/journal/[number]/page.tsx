import type { Metadata } from 'next';
import { JournalEntryPage } from '@/features/journal/journal-pages';

export const metadata: Metadata = { title: 'Entry' };

export default async function Page({ params }: { readonly params: Promise<{ readonly number: string }> }) {
  const { number } = await params;
  return <JournalEntryPage refValue={decodeURIComponent(number)} />;
}

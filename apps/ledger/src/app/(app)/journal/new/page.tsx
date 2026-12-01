import type { Metadata } from 'next';
import { NewJournalEntryPage } from '@/features/journal/journal-pages';

export const metadata: Metadata = { title: 'New entry' };

export default async function Page() {
  return <NewJournalEntryPage />;
}

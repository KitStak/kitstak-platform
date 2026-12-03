import type { Metadata } from 'next';
import { OpeningPage } from '@/features/imports/opening-page';

export const metadata: Metadata = { title: 'Move from QuickBooks' };

export default function Page() {
  return <OpeningPage />;
}

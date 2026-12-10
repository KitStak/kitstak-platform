import type { Metadata } from 'next';
import { CollectionsPage } from '@/features/collections/collections-page';

export const metadata: Metadata = { title: 'Collections' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { asOf } = await searchParams;
  return <CollectionsPage asOf={typeof asOf === 'string' ? asOf : undefined} />;
}

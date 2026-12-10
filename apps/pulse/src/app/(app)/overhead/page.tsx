import type { Metadata } from 'next';
import { OverheadPage } from '@/features/overhead';

export const metadata: Metadata = { title: 'Overhead' };

export default function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <OverheadPage searchParams={searchParams} />;
}

import type { Metadata } from 'next';
import { SchedulePage } from '@/features/schedule/schedule-page';

export const metadata: Metadata = { title: 'Schedule' };

export default async function Page({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const one = (key: string): string | undefined =>
    typeof raw[key] === 'string' ? (raw[key] as string) : undefined;
  return (
    <SchedulePage search={{ site: one('site'), week: one('week'), fill: one('fill'), slots: one('slots') }} />
  );
}

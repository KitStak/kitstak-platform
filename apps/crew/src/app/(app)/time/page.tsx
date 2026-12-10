import type { Metadata } from 'next';
import { TimesheetPage } from '@/features/time/timesheet-page';

export const metadata: Metadata = { title: 'Time' };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export default async function Page({ searchParams }: { readonly searchParams: Promise<Query> }) {
  const query = await searchParams;
  return (
    <TimesheetPage
      query={{
        site: one(query.site),
        week: one(query.week),
        only: one(query.only),
        agency: one(query.agency),
      }}
    />
  );
}

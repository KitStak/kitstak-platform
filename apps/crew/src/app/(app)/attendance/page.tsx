import type { Metadata } from 'next';
import { AttendancePage } from '@/features/attendance/attendance-page';

export const metadata: Metadata = { title: 'Attendance' };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export default async function Page({ searchParams }: { readonly searchParams: Promise<Query> }) {
  const query = await searchParams;
  return (
    <AttendancePage
      filters={{
        siteId: one(query.site),
        from: one(query.from),
        to: one(query.to),
        kind: one(query.kind),
        state: one(query.state),
        personId: one(query.person),
      }}
    />
  );
}

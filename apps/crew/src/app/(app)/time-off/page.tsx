import type { Metadata } from 'next';
import { TimeOffPage } from '@/features/time-off/time-off-page';

export const metadata: Metadata = { title: 'Time off' };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export default async function Page({ searchParams }: { readonly searchParams: Promise<Query> }) {
  const query = await searchParams;
  const site = one(query.site);
  const from = one(query.from);
  return (
    <TimeOffPage
      siteId={site && /^[0-9a-f-]{36}$/i.test(site) ? site : null}
      from={from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null}
      tab={one(query.tab)}
    />
  );
}

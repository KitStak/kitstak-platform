import type { Metadata } from 'next';
import { PlanPage } from '@/features/plan/plan-page';

export const metadata: Metadata = { title: 'Labor plan' };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export default async function Page({ searchParams }: { readonly searchParams: Promise<Query> }) {
  const query = await searchParams;
  const site = one(query.site);
  const day = one(query.day);
  return (
    <PlanPage
      siteId={site && /^[0-9a-f-]{36}$/i.test(site) ? site : null}
      day={day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null}
    />
  );
}

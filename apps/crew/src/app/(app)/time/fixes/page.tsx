import type { Metadata } from 'next';
import { FixesPage } from '@/features/time/fixes-page';

export const metadata: Metadata = { title: 'Needs a fix' };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export default async function Page({ searchParams }: { readonly searchParams: Promise<Query> }) {
  const query = await searchParams;
  const site = one(query.site);
  return <FixesPage siteId={site && /^[0-9a-f-]{36}$/i.test(site) ? site : null} kind={one(query.kind)} />;
}

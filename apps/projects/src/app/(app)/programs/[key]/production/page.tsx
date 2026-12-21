import { LiveProductionTab } from '@/features/programs/production/production-tab';
import { isRangeKind } from '@/lib/production-range';
import { getProduction } from '@/server/domain/programs/production';
import { pageContext } from '@/server/page';
import { routes } from '@/lib/routes';

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);

export default async function Page({
  params,
  searchParams,
}: {
  readonly params: Promise<{ key: string }>;
  readonly searchParams: Promise<Search>;
}) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const search = await searchParams;
  const { ctx } = await pageContext(routes.programTab(key, 'production'));
  const range = one(search.range);
  const data = await getProduction(ctx, key, {
    range: isRangeKind(range) ? range : undefined,
    from: one(search.from),
    to: one(search.to),
  });
  return <LiveProductionTab data={data} />;
}

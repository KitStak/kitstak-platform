import { LiveProductionTab } from '@/features/programs/production/production-tab';
import { getProduction } from '@/server/domain/programs/production';
import { pageContext } from '@/server/page';
import { routes } from '@/lib/routes';

export default async function Page({ params }: { readonly params: Promise<{ key: string }> }) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const { ctx } = await pageContext(routes.programTab(key, 'production'));
  return <LiveProductionTab data={await getProduction(ctx, key)} />;
}

import { Page } from '@/components/layout/page';
import { PageBlocked } from '@/features/access/page-blocked';
import { routes } from '@/lib/routes';
import type { SiteDTO } from '@/lib/types';
import { getOverhead, listSites } from '@/server/domain';
import { pulsePage } from '@/server/page';
import { OverheadView } from './overhead-view';

type Search = Promise<Record<string, string | string[] | undefined>>;

/** Sites are only for the "which site" choice of a repeating cost: a failed read hides that choice. */
async function softSites(read: Promise<SiteDTO[]>): Promise<SiteDTO[]> {
  try {
    return await read;
  } catch {
    return [];
  }
}

/** Overhead (docs/integration/OVERHEAD.md): company costs by month, what the hourly rates covered, and repeating costs. */
export async function OverheadPage({ searchParams }: { readonly searchParams?: Search }) {
  const params = (await searchParams) ?? {};
  const wanted =
    typeof params.month === 'string' && /^\d{4}-\d{2}$/.test(params.month) ? `${params.month}-01` : null;
  const page = await pulsePage(routes.overhead(), 'overhead');
  if (page.blocked || !page.access.seesMoney) return <PageBlocked title="Overhead" role={page.access.role} />;
  const [overhead, sites] = await Promise.all([getOverhead(page.ctx), softSites(listSites(page.ctx))]);
  const month = overhead.months.some((item) => item.month === wanted) ? wanted : null;
  return (
    <Page title="Overhead" width="full">
      <OverheadView
        initial={overhead}
        initialMonth={month}
        sites={sites.filter((site) => !site.archivedAt).map((site) => ({ id: site.id, name: site.name }))}
      />
    </Page>
  );
}

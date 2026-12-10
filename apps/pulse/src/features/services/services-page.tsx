import { notFound } from 'next/navigation';
import { FileSpreadsheet, SearchX } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/pulse/button-link';
import { Teach } from '@/components/pulse/teach';
import { PageBlocked } from '@/features/access/page-blocked';
import { routes } from '@/lib/routes';
import type { VasServiceDTO } from '@/lib/types';
import {
  getProfit,
  getSettings,
  getVasService,
  listSites,
  listVasEntries,
  listVasServices,
  todayInZone,
} from '@/server/domain';
import { suggestBucket } from '@/lib/profit/trends';
import { parsePeriod, searchGetter } from '@/features/profit/period';
import { isDomainError } from '@/server/errors';
import { pulsePage, type PulsePage } from '@/server/page';
import { ServiceView } from './service-view';
import { ServicesView } from './services-view';

/** The period the list opens on. The same default as `services-view.tsx`. */
const SERVICES_PERIOD_DEFAULTS = { preset: 'last_90' } as const;

const crumbs = [
  { label: 'Profit', href: routes.profit() },
  { label: 'Extra services', href: routes.services() },
];

async function clock(page: PulsePage): Promise<{ today: string; weekStart: number; targetMarginBp: number }> {
  const [settings, sites] = await Promise.all([
    getSettings(page.ctx).catch(() => undefined),
    listSites(page.ctx).catch(() => undefined),
  ]);
  const site = sites?.find((item) => item.isDefault) ?? sites?.[0];
  return {
    today: site?.today ?? todayInZone(settings?.timezone ?? 'UTC'),
    weekStart: settings?.weekStart ?? 1,
    targetMarginBp: settings?.defaultTargetMarginBp ?? 3000,
  };
}

/** Extra services: the catalog (price, standard cost, target pace) and profit by service, with the underpriced ones flagged. */
export async function ServicesPage({
  searchParams,
}: { readonly searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const query = (await searchParams) ?? {};
  const page = await pulsePage(routes.services(), 'profit');
  if (page.blocked || !page.access.seesMoney)
    return <PageBlocked title="Extra services" role={page.access.role} />;
  const canManage = page.can('vas:manage');
  const [services, time] = await Promise.all([
    listVasServices(page.ctx, { includeInactive: true }).catch(() => undefined),
    clock(page),
  ]);
  // The profit by service for the period in the address is read here too, so the table arrives
  // with its numbers and its rows do not change size or order a moment after the first paint.
  const period = parsePeriod(searchGetter(query), time.today, time.weekStart, SERVICES_PERIOD_DEFAULTS);
  const range = { from: period.from, to: period.to };
  const profit = await getProfit(page.ctx, 'service', range, { trend: true }).catch(() => undefined);
  return (
    <Page
      title="Extra services"
      width="full"
      breadcrumbs={[crumbs[0]!, { label: 'Extra services' }]}
      actions={
        page.can('import:run') ? (
          <ButtonLink
            href={routes.newImport('services')}
            variant="secondary"
            icon={<FileSpreadsheet aria-hidden />}
            className="hidden sm:inline-flex"
          >
            Import services
          </ButtonLink>
        ) : null
      }
    >
      <ServicesView
        initialServices={services}
        initialProfit={profit ? { ...range, profit } : undefined}
        {...time}
        canManage={canManage}
        canImport={page.can('import:run')}
        orgSlug={page.context.org.slug}
      />
    </Page>
  );
}

/** One extra service: its numbers, price against standard cost, the clients using it and its entries. */
export async function ServicePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = decodeURIComponent((await params).id);
  const query = (await searchParams) ?? {};
  const page = await pulsePage(routes.service(id), 'profit');
  if (page.blocked || !page.access.seesMoney)
    return <PageBlocked title="Extra service" role={page.access.role} />;
  let service: VasServiceDTO | null = null;
  try {
    service = await getVasService(page.ctx, id);
  } catch (error) {
    if (isDomainError(error) && error.code === 'NOT_FOUND') notFound();
  }
  if (!service) {
    return (
      <Page title="Extra service" breadcrumbs={[...crumbs, { label: 'Service' }]}>
        <Panel>
          <Teach
            testId="service-load-failed"
            icon={SearchX}
            title="We could not load this service"
            why="Something went wrong on our side while reading this service. Your data is safe. Go back to the list and open it again."
            actions={<ButtonLink href={routes.services()}>See all extra services</ButtonLink>}
          />
        </Panel>
      </Page>
    );
  }
  const time = await clock(page);
  // The numbers for the period in the address are read here too, so the tiles and the note above
  // them arrive whole on the first paint instead of pushing the page down a moment later.
  const period = parsePeriod(searchGetter(query), time.today, time.weekStart, SERVICES_PERIOD_DEFAULTS);
  const scope = { from: period.from, to: period.to, vasServiceId: service.id };
  const [trend, entries] = await Promise.all([
    getProfit(page.ctx, suggestBucket(period), scope).catch(() => undefined),
    listVasEntries(page.ctx, {
      vasServiceId: service.id,
      from: period.from,
      to: period.to,
      limit: 500,
    }).catch(() => undefined),
  ]);
  const initial = trend && entries ? { from: period.from, to: period.to, trend, entries } : undefined;
  return (
    <Page
      title={service.name}
      subtitle={`${service.code} · billed in ${service.unitLabel}`}
      width="full"
      breadcrumbs={[...crumbs, { label: service.name }]}
    >
      <ServiceView
        service={service}
        {...time}
        initial={initial}
        canManage={page.can('vas:manage')}
        orgSlug={page.context.org.slug}
      />
    </Page>
  );
}

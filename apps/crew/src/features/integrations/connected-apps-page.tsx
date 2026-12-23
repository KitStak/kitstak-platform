import 'server-only';
import { after } from 'next/server';
import { Blocks } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { ParkedDeliveries } from '@kitstak/ui/parked-deliveries';
import { appUrls } from '@/server/env';
import { parkedForCrew, readConnectedApps } from '@/server/integrations/connected-apps';
import { syncIfStale } from '@/server/integrations/sync';
import { pageFor } from '@/server/page';
import { AppsPanel, PeopleLinksPanel, SiteLinksPanel } from './connected-apps-view';

/** `/settings/apps` (docs/crew/SPEC.md 8.1): what Crew reads from the other KitStak apps, and the links it needs. */
export async function ConnectedAppsPage() {
  const { ctx, can, locked, access } = await pageFor('/settings/apps');
  if (locked) return null;
  if (!can('settings:manage')) return <BlockedPage title="Connected apps" role={access.role} />;
  const [data, parked] = await Promise.all([readConnectedApps(ctx), parkedForCrew(ctx)]);
  // A stale app refreshes after the page is sent, so opening the page never waits on a sync.
  after(() => syncIfStale(ctx, 'page'));
  // A view only app still shows its site and people links, read only (CR-4).
  const anyShown = data.apps.some((app) => app.state === 'connected' || app.state === 'view_only');
  return (
    <Page
      title="Connected apps"
      icon={<Blocks aria-hidden className="size-6 text-icon" />}
      subtitle="Crew reads from the other KitStak apps in this workspace, so nothing is typed twice."
    >
      <div className="flex flex-col gap-4">
        <AppsPanel apps={data.apps} ledger={data.ledger} />
        <ParkedDeliveries app="Crew" parked={parked} portalUrl={appUrls().portal} />
        {anyShown ? (
          <SiteLinksPanel
            sites={data.sites}
            pulseSites={data.pulseSites}
            wmsWarehouses={data.wmsWarehouses}
            pulseReadOnly={data.pulseReadOnly}
            wmsReadOnly={data.wmsReadOnly}
          />
        ) : null}
        {data.wmsUsers ? (
          <PeopleLinksPanel people={data.people} wmsUsers={data.wmsUsers} readOnly={data.wmsReadOnly} />
        ) : null}
      </div>
    </Page>
  );
}

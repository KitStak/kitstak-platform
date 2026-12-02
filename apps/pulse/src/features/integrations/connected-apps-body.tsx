/**
 * Server half of Settings, Connected apps: loads the connection state and the links, starts a
 * background refresh of any app whose last sync is stale (never blocking the page), and hands
 * over to the client view. KitStak Crew gets its own card when Crew is open to this workspace.
 */
import { after } from 'next/server';
import { canPulse } from '@/lib/permissions';
import { appUrls } from '@/server/env';
import { getConnectedApps, getCrewConnection, listLinkedJobs, requirePulse, syncIfStale, type DomainContext } from '@/server/domain';
import { ConnectedAppsView } from './connected-apps';
import { CrewCard } from './crew-card';

export async function ConnectedAppsBody({ ctx }: { readonly ctx: DomainContext }) {
  const [initial, links, crew, access] = await Promise.all([
    getConnectedApps(ctx),
    listLinkedJobs(ctx).catch(() => []),
    getCrewConnection(ctx).catch(() => null),
    requirePulse(ctx, 'pulse:read'),
  ]);
  after(() => syncIfStale(ctx));
  return (
    <div className="flex flex-col gap-5">
      <ConnectedAppsView initial={initial} initialLinks={links} portalUrl={appUrls().portal} />
      {crew?.state === 'connected' ? (
        <CrewCard initial={crew} canManage={canPulse(access.role, 'job:manage')} canManageRates={canPulse(access.role, 'rate:manage')} />
      ) : null}
    </div>
  );
}

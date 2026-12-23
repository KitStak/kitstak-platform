/**
 * Server half of Settings, Connected apps: loads the connection state and the links, starts a
 * background refresh of any app whose last sync is stale (never blocking the page), and hands
 * over to the client view. KitStak Crew and KitStak Ledger each get their own card when open to this workspace.
 */
import { after } from 'next/server';
import { ParkedDeliveries } from '@kitstak/ui/parked-deliveries';
import { canPulse } from '@/lib/permissions';
import { appUrls } from '@/server/env';
import {
  getConnectedApps,
  getCrewConnection,
  getLedgerConnection,
  listLinkedJobs,
  parkedForPulse,
  requirePulse,
  syncIfStale,
  type DomainContext,
} from '@/server/domain';
import { ConnectedAppsView } from './connected-apps';
import { CrewCard } from './crew-card';
import { LedgerCard } from './ledger-card';

export async function ConnectedAppsBody({ ctx }: { readonly ctx: DomainContext }) {
  const [initial, links, crew, ledger, access] = await Promise.all([
    getConnectedApps(ctx),
    listLinkedJobs(ctx).catch(() => []),
    getCrewConnection(ctx).catch(() => null),
    getLedgerConnection(ctx).catch(() => null),
    requirePulse(ctx, 'pulse:read'),
  ]);
  const manages = canPulse(access, 'settings:manage');
  const parked = manages ? await parkedForPulse(ctx) : null;
  after(() => syncIfStale(ctx));
  return (
    <div className="flex flex-col gap-5">
      <ConnectedAppsView initial={initial} initialLinks={links} portalUrl={appUrls().portal} />
      {manages ? <ParkedDeliveries app="Pulse" parked={parked} portalUrl={appUrls().portal} /> : null}
      {crew?.state === 'connected' ? (
        <CrewCard
          initial={crew}
          canManage={canPulse(access, 'job:manage')}
          canManageRates={canPulse(access, 'rate:manage')}
          canChangeSettings={manages}
        />
      ) : null}
      {ledger?.state === 'connected' || ledger?.state === 'view_only' ? (
        <LedgerCard initial={ledger} canManage={canPulse(access, 'job:manage')} />
      ) : null}
    </div>
  );
}

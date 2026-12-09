/**
 * The scheduler tick (`/api/v1/cron/tick`, every 15 minutes). Today it runs the attendance day
 * rollover (docs/crew/SPEC.md 4.7): for each site whose clock is past 03:00 and whose yesterday was not
 * worked yet, every day after `sites.last_rollover_date` up to yesterday. The site list is read across
 * workspaces (`asSystem`, cron fan out by design); each site's work runs inside its own workspace.
 * One site failing never stops the others. Then, per workspace, the card notices (SPEC 4.10): once when a
 * card enters Ending soon and once when it expires, to the supervisors of the person's home site.
 */
import 'server-only';
import { and, isNull } from 'drizzle-orm';
import { db } from '@/server/db';
import { asSystem, withOrg } from '@/server/db/scope';
import { sites } from '@/server/db/schema';
import { rolloverDue, rolloverSite } from './attendance-engine';
import { sendCertNotices } from './cert-notices';
import { syncIfStale } from '@/server/integrations/sync';

/** No user acts on a cron sync; activity rows carry no actor (`actorKind = integration`). */
const SYSTEM_USER = '00000000-0000-0000-0000-000000000000';

export interface TickResult {
  readonly sitesChecked: number;
  readonly sitesRolled: number;
  readonly eventsAdded: number;
  readonly eventsRemoved: number;
  readonly failed: number;
  readonly certNotices: number;
  /** Workspaces whose connected apps were synced (SPEC 8: the cron tick keeps them fresh). */
  readonly synced: number;
}

export async function runTick(now: Date = new Date()): Promise<TickResult> {
  const siteRows = await asSystem('cron fan out: sites due for the attendance rollover', () =>
    db
      .select({ id: sites.id, orgId: sites.orgId, timezone: sites.timezone, last: sites.lastRolloverDate })
      .from(sites)
      .where(and(isNull(sites.deletedAt), isNull(sites.archivedAt))),
  );
  let rolled = 0;
  let added = 0;
  let removed = 0;
  let failed = 0;
  for (const site of siteRows) {
    if (!rolloverDue(site.timezone, site.last, now)) continue;
    try {
      const result = await withOrg(site.orgId, () =>
        db.transaction((tx) => rolloverSite(tx, site.orgId, site.id, { now })),
      );
      rolled += 1;
      added += result.added;
      removed += result.removed;
    } catch (error) {
      failed += 1;
      console.error('[crew] attendance rollover failed', {
        siteId: site.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  let certNotices = 0;
  for (const orgId of [...new Set(siteRows.map((site) => site.orgId))]) {
    try {
      const result = await withOrg(orgId, () => db.transaction((tx) => sendCertNotices(tx, orgId, now)));
      certNotices += result.notices;
    } catch (error) {
      failed += 1;
      console.error('[crew] card notices failed', {
        orgId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  let synced = 0;
  for (const orgId of [...new Set(siteRows.map((site) => site.orgId))]) {
    // Connected apps (SPEC 8): Pulse classes, Projects builds, WMS work and CRM deals. Never throws.
    await withOrg(orgId, () =>
      syncIfStale(
        {
          orgId,
          orgSlug: '',
          userId: SYSTEM_USER,
          userName: 'Crew',
          orgRole: 'owner',
          actorKind: 'integration',
        },
        'cron',
      ),
    );
    synced += 1;
  }
  return {
    sitesChecked: siteRows.length,
    sitesRolled: rolled,
    eventsAdded: added,
    eventsRemoved: removed,
    failed,
    certNotices,
    synced,
  };
}

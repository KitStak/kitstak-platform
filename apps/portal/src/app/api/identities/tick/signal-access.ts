import {
  getEntitlementsFresh,
  getModuleAccess,
  isDevAllowAll,
  moduleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import { reconcileSignalAccess } from '@kitstak/events';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';

// Consumer cron jobs skip inactive workspaces. Resolve access in the tenant's
// repeatable-read transaction, independently of a consumer's settings or activity.
// Propagate lookup errors so a partial or failed read cannot discard work.
export async function reconcileWorkspaceSignals(client: PoolClient, orgId: string) {
  const db = drizzle(client);
  const entitlements = db as unknown as EntitlementsDb;
  const features = { pulse: 'pulse.app', projects: 'projects.app', crew: 'crew.app' };
  const snapshot = isDevAllowAll() ? null : await getEntitlementsFresh(entitlements, orgId, features);
  for (const consumer of ['pulse', 'projects', 'crew'] as const) {
    const access = snapshot
      ? moduleAccess(snapshot[consumer])
      : offlineEntitlements()
        ? 'full'
        : await getModuleAccess(entitlements, orgId, consumer, features[consumer]);
    await reconcileSignalAccess(db, orgId, consumer, access);
  }
}

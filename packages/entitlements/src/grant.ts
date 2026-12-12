/**
 * Manual entitlement writes: the grant CLI (`scripts/grant.ts`) wraps them per org slug. Trials and
 * the billing sync write through `setEntitlement` in `./write.ts`, which never overwrites a live
 * manual grant or a staff revoke made here.
 */
import { and, eq, sql } from 'drizzle-orm';
import { entitlements, type EntitlementSource, type EntitlementStatus } from '@kitstak/db/schema';
import type { EntitlementsDb } from './db';
import type { Module } from './modules';
import { clearEntitlementsCache } from './read';

async function upsertEntitlement(
  db: EntitlementsDb,
  orgId: string,
  module: Module,
  status: EntitlementStatus,
  source: EntitlementSource,
  revokedAt: Date | null,
): Promise<void> {
  await db
    .insert(entitlements)
    .values({ orgId, module, status, source, revokedAt })
    .onConflictDoUpdate({
      target: [entitlements.orgId, entitlements.module],
      set: { status, source, revokedAt, updatedAt: new Date() },
    });
  // The writer's own process must see the new state immediately; other processes
  // converge within the 60s TTL.
  clearEntitlementsCache(orgId);
}

/** Grants a module to an org (upsert → `active`). Also lifts a staff revoke. */
export async function grantModule(
  db: EntitlementsDb,
  orgId: string,
  module: Module,
  source: EntitlementSource = 'manual',
): Promise<void> {
  await upsertEntitlement(db, orgId, module, 'active', source, null);
}

/**
 * Revokes a module from an org (upsert → `canceled`, `revoked_at` set; the row is kept as history).
 * The revoke sticks: trials and the billing sync never change the row, also while a subscription
 * still bills the app (TR-16). Staff lift it with `grantModule` or `releaseModule`.
 */
export async function revokeModule(
  db: EntitlementsDb,
  orgId: string,
  module: Module,
  source: EntitlementSource = 'manual',
): Promise<void> {
  await upsertEntitlement(db, orgId, module, 'canceled', source, new Date());
}

/**
 * Hands an app back to billing: ends a manual grant or lifts a staff revoke. The row becomes
 * `canceled` with source `manual` and no revoke date, so it reads locked until the next trial or
 * billing write replaces it (what a revoke did before F-124). A row that trials or billing own is not
 * touched. Returns whether a row changed.
 */
export async function releaseModule(db: EntitlementsDb, orgId: string, module: Module): Promise<boolean> {
  const [row] = await db
    .select({ source: entitlements.source, revokedAt: entitlements.revokedAt })
    .from(entitlements)
    .where(and(eq(entitlements.orgId, orgId), eq(entitlements.module, module)));
  if (!row || (row.source !== 'manual' && row.revokedAt === null)) return false;
  // The same check again inside the write, so a billing write that lands in between is kept.
  const written = await db
    .insert(entitlements)
    .values({ orgId, module, status: 'canceled', source: 'manual', revokedAt: null })
    .onConflictDoUpdate({
      target: [entitlements.orgId, entitlements.module],
      set: { status: 'canceled', source: 'manual', revokedAt: null, updatedAt: new Date() },
      setWhere: sql`${entitlements.source} = 'manual' OR ${entitlements.revokedAt} IS NOT NULL`,
    })
    .returning({ id: entitlements.id });
  clearEntitlementsCache(orgId);
  return written.length > 0;
}

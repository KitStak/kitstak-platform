/**
 * The full-row entitlement writer (docs/billing/CONTRACTS.md section 8). Trials and the billing sync
 * in `@kitstak/billing` write `core.entitlements` through this one function, so the rule "a live
 * manual grant and a staff revoke are never touched" holds in one place, inside one SQL statement.
 */
import { sql } from 'drizzle-orm';
import { entitlements, type EntitlementSource, type EntitlementStatus } from '@kitstak/db/schema';
import type { EntitlementsDb } from './db';
import type { Module } from './modules';
import { clearEntitlementsCache } from './read';

export interface EntitlementWrite {
  readonly orgId: string;
  readonly module: Module;
  readonly status: EntitlementStatus;
  readonly source: EntitlementSource;
  readonly periodEnd: Date | null;
  readonly seats: number | null;
  readonly stripeSubscriptionId: string | null;
  readonly stripePriceId: string | null;
}

/**
 * Upsert on (org_id, module) that writes every column. Returns false and writes nothing when the
 * write is not itself 'manual' and the existing row is a live manual grant (source 'manual' and
 * status 'active') or a staff revoke (`revoked_at` set, TR-16): a Stripe sync never opens a revoked
 * app again, also while the subscription still bills it. A manual write replaces anything and clears
 * the revoke. Clears this process's cache for the org.
 *
 * The guard is part of the upsert itself (`ON CONFLICT ... DO UPDATE ... WHERE`), so two writers
 * racing on one row can never stomp a manual grant or a revoke.
 */
export async function setEntitlement(db: EntitlementsDb, write: EntitlementWrite): Promise<boolean> {
  const now = new Date();
  const values = {
    orgId: write.orgId,
    module: write.module,
    status: write.status,
    source: write.source,
    currentPeriodEnd: write.periodEnd,
    seats: write.seats,
    stripeSubscriptionId: write.stripeSubscriptionId,
    stripePriceId: write.stripePriceId,
    revokedAt: null,
  };
  const written = await db
    .insert(entitlements)
    .values(values)
    .onConflictDoUpdate({
      target: [entitlements.orgId, entitlements.module],
      set: { ...values, updatedAt: now },
      setWhere:
        write.source === 'manual'
          ? undefined
          : sql`NOT (${entitlements.source} = 'manual' AND ${entitlements.status} = 'active') AND ${entitlements.revokedAt} IS NULL`,
    })
    .returning({ id: entitlements.id });
  clearEntitlementsCache(write.orgId);
  return written.length > 0;
}

/**
 * Phase 8 seed (docs/crew/SPEC.md 8, 10): runs Sync now for every sibling app once, as the seed owner,
 * so the Crew sites link to the Pulse sites and WMS warehouses, Pulse labor classes are mirrored,
 * Projects builds and WMS work land as plan rows and won CRM deals as signals. An app that is not in
 * this database is skipped (fail soft). Idempotent: a second run changes nothing it already made.
 */
import 'server-only';
import { and, eq, isNull, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { sites } from '@/server/db/schema';
import type { DomainContext } from '@/server/domain/_shared';
import { syncNow } from '@/server/integrations/sync';

export interface Phase8Summary {
  readonly apps: Readonly<Record<string, string>>;
  readonly linkedSites: number;
  readonly checks: readonly string[];
}

export const seedPhase8 = scoped(async function seedPhase8(ctx: DomainContext): Promise<Phase8Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const results = await syncNow(ctx, 'all');
  const apps = Object.fromEntries(
    results.map((result) => [result.app, `${result.status}: ${result.message}`]),
  );
  const [linked] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNotNull(sites.pulseSiteId)));
  const failed = results.filter((result) => result.status === 'failed');
  return {
    apps,
    linkedSites: linked?.count ?? 0,
    checks: [
      failed.length === 0
        ? 'ok: no app failed to sync'
        : `failed: ${failed.map((result) => result.app).join(', ')}`,
    ],
  };
});

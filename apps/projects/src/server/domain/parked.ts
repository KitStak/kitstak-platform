/** Updates for Projects that stopped after their tries, for Settings, Integrations (OR-31). */
import 'server-only';
import { parkedDeliveries } from '@kitstak/db/delivery-operations';
import { projectsRecovery } from '@kitstak/pm-bridge/recovery';
import { db } from '@/server/db';
import type { DomainContext } from './_shared';
import { requireOrg } from './access';

/** Null when the list cannot be read, so the page still works. */
export async function parkedForProjects(ctx: DomainContext) {
  requireOrg(ctx, 'workspace:manage');
  return parkedDeliveries(db, ctx.orgId, 'projects', projectsRecovery).catch((error: unknown) => {
    console.error('[projects] parked list failed', error instanceof Error ? error.message : error);
    return null;
  });
}

/** Updates for Pulse that stopped after their tries, for Settings, Connected apps (OR-31). */
import 'server-only';
import { parkedDeliveries } from '@kitstak/db/delivery-operations';
import { pulseRecovery } from '@kitstak/pulse-bridge/recovery';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from './_shared';
import { requirePulse } from './access';

/** Null when the list cannot be read, so the page still works. */
export const parkedForPulse = scoped(async function parkedForPulse(ctx: DomainContext) {
  await requirePulse(ctx, 'settings:manage');
  return parkedDeliveries(db, ctx.orgId, 'pulse', pulseRecovery).catch((error: unknown) => {
    console.error('[pulse] parked list failed', error instanceof Error ? error.message : error);
    return null;
  });
});

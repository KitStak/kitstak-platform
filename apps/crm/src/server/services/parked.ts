/** Updates for the CRM that stopped after their tries, for Automations, Integrations (OR-31). */
import 'server-only';
import { parkedDeliveries } from '@kitstak/db/delivery-operations';
import { ForbiddenError } from '@/server/http/errors';
import { logger } from '@/server/logger';
import { adminMay } from '../rbac/authorize';
import type { ServiceContext } from './context';

/** Null when the list cannot be read, so the page still works. */
export async function parkedForCrm(ctx: ServiceContext) {
  if (!adminMay(ctx, 'core.org.update')) throw new ForbiddenError();
  return parkedDeliveries(ctx.db, ctx.orgId, 'crm').catch((error: unknown) => {
    logger.error('deliveries.parked_list_failed', {
      orgId: ctx.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  });
}

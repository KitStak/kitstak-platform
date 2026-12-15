import { canAccess, CAPABILITIES, ORDER_HANDOFFS } from '@kitstak/capabilities';
import { fulfillOrder, type OrderOrigin } from '@kitstak/db/order-requests';
import { claimDealOrder, DealOrderConflict, type Executor } from '@kitstak/events';
import { conflictError, validationError } from '@/server/api/errors';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { warehouseOrgId } from '@/server/auth/credentials';
import {
  getEntitlementsFresh,
  isDevAllowAll,
  moduleAccess,
  getModuleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';

async function handoffEnabled(db: AppDb, org: string, source: OrderOrigin) {
  const { app, source: cap, target } = ORDER_HANDOFFS[source];
  const reader = db as unknown as EntitlementsDb;
  // Billing overrides never suppress organization switches.
  if (isDevAllowAll()) {
    return (
      (await getModuleAccess(reader, org, app, cap)) === 'full' &&
      (await getModuleAccess(reader, org, 'wms', target)) === 'full'
    );
  }
  const plans = await getEntitlementsFresh(reader, org, { [app]: cap, wms: target });
  return moduleAccess(plans[app]) === 'full' && moduleAccess(plans.wms) === 'full';
}

export async function fromRequest<T extends { id: string }>(
  db: AppDb,
  auth: AuthContext,
  source: OrderOrigin,
  query: URLSearchParams,
  clientId: string,
  create: () => Promise<T>,
) {
  const id = query.get('orderRequest');
  if (id === null) return create();
  const orgId = await warehouseOrgId(db);
  const { app, source: cap } = ORDER_HANDOFFS[source];
  if (
    orgId !== auth.user.orgId ||
    query.getAll('orderRequest').length !== 1 ||
    !id ||
    !(await handoffEnabled(db, orgId, source).catch(() => false))
  )
    throw validationError('This order request is unavailable.');
  // The native source session issued this request. Both plan and capability switches
  // have just been re-read. WMS owns the create right and validates line and site scope.
  if (
    !auth.assignments ||
    !canAccess(
      { orgId, entitlements: { [app]: 'full', wms: 'full' }, settings: {} },
      {
        apps: [app, 'wms'],
        principal: { kind: 'session', orgId, userId: auth.user.id, assignments: auth.assignments },
      },
      {
        capability: cap,
        permission: CAPABILITIES[cap].permission,
      },
      { orgId },
    ).allow
  )
    throw validationError('This order request is unavailable.');
  const track =
    source === 'deal' &&
    process.env.KITSTAK_DEAL_WON_PREVIEW_ORG === orgId &&
    (process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'));
  const row = await fulfillOrder(
    db,
    { orgId, userId: auth.user.id },
    source,
    id,
    clientId,
    create,
    track
      ? async (deal, board) => {
          try {
            return await claimDealOrder(db as unknown as Executor, orgId, deal, board, clientId);
          } catch (error) {
            if (error instanceof DealOrderConflict)
              throw conflictError(
                'The order was not created. Check the won deal and its customer in CRM. If they are correct, ask an admin to review the deal notification.',
              );
            throw error;
          }
        }
      : undefined,
  );
  if (!row) throw validationError('Check the customer or open a fresh request from the original record.');
  return row;
}

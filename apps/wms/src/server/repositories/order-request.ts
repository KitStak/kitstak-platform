import { canAccess, CAPABILITIES, ORDER_HANDOFFS } from '@kitstak/capabilities';
import { salesEnabled } from '@kitstak/db/sales-workflows';
import { fulfillOrder, type OrderOrigin, type RequestedBuild } from '@kitstak/db/order-requests';
import { validationError } from '@/server/api/errors';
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
  create: (build?: RequestedBuild) => Promise<T>,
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
  // A won deal can only be redeemed while the workspace explicitly opts in.
  // Hold the switch through the warehouse transaction, including order creation.
  if (source === 'deal' && !(await salesEnabled(db, orgId, ORDER_HANDOFFS.deal.source).catch(() => false)))
    throw validationError('This order request is unavailable.');
  // The native source session issued this request. Both plan and capability switches
  // have just been re-read. WMS owns the create right and validates line and site scope.
  if (
    !auth.assignments ||
    !canAccess(
      { orgId, entitlements: { [app]: 'full', wms: 'full' }, settings: { [cap]: true } },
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
  const row = await fulfillOrder(db, { orgId, userId: auth.user.id }, source, id, clientId, create);
  if (!row) throw validationError('Check the customer or open a fresh request from the original record.');
  return row;
}

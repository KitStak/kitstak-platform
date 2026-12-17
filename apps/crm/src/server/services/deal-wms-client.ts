/**
 * F-29: after a deal is won, offer to start the WMS client from its CRM account (or show the one
 * it is linked to), so the client is not typed again in the warehouse. Read only: the WMS makes the
 * client and writes the link when the person saves it there.
 *
 * Sibling rule (CR-4, F-127): a view only WMS still shows the linked client; the offer to start a
 * new one is a write into the WMS, so it shows only while the WMS has full access.
 */
import { salesEnabled } from '@kitstak/db/sales-workflows';
import { acceptWonDeal } from '@kitstak/events';
import { requestOrder } from '@kitstak/db/order-requests';
import { BadRequestError, ForbiddenError, NotFoundError } from '@/server/http/errors';
import { contextHasPermission } from '@/server/rbac/permissions';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { dealFacts, type Executor as DealFactsExecutor } from '@kitstak/db/crm-deal-facts';
import { orgSiblingLevel } from '@/server/entitlements';
import { HIDDEN_DEAL_WMS_CLIENT, newWmsClientUrl, type DealWmsClientDto } from '@/lib/deal-wms-client';
import { requireItem } from './access';
import { inTransaction, type ServiceContext } from './context';
import { canReadItem, linkedCustomer, wmsBase } from './wms-activity';

async function canEditDeal(ctx: ServiceContext, itemId: string): Promise<boolean> {
  if (!ctx.userId || !contextHasPermission(ctx, 'item:write')) return false;
  try {
    await requireItem(ctx, itemId, 'write');
    return true;
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) return false;
    throw error;
  }
}

export async function getDealWmsClient(ctx: ServiceContext, itemId: string): Promise<DealWmsClientDto> {
  const dto = { ...(await resolveDealWmsClient(ctx, itemId)) };
  delete dto.matchedCustomerId;
  return dto;
}

async function resolveDealWmsClient(
  ctx: ServiceContext,
  itemId: string,
): Promise<DealWmsClientDto & { matchedCustomerId?: string }> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if (board.kind !== 'deals' || item.parentItemId !== null || item.deletedAt !== null)
    return HIDDEN_DEAL_WMS_CLIENT;
  const level = await orgSiblingLevel(ctx.orgId, ...integration('crm.wms.client_link', 'read'));
  if (level === 'off') return HIDDEN_DEAL_WMS_CLIENT;
  const facts = await dealFacts(ctx.db as unknown as DealFactsExecutor, ctx.orgId, item.id).catch(() => null);
  if (!facts?.won) return HIDDEN_DEAL_WMS_CLIENT;
  // An account the caller cannot read is treated as no account, so its existence does not leak.
  const accountId =
    facts.accountItemId && (await canReadItem(ctx, facts.accountItemId)) ? facts.accountItemId : null;
  const base = wmsBase();
  const client = accountId ? await linkedCustomer(ctx, accountId) : null;
  if (client) {
    return {
      matchedCustomerId: client.id,
      show: true,
      canOrder:
        level === 'full' &&
        facts.coreCustomerId === client.id &&
        (await canEditDeal(ctx, itemId)) &&
        (await salesEnabled(ctx.db, ctx.orgId, 'crm.wms.order_request')) &&
        (await orgSiblingLevel(ctx.orgId, ...integration('crm.wms.order_request', 'write'))) === 'full',
      client: {
        code: client.code,
        name: client.name,
        url: `${base}/clients/${encodeURIComponent(client.id)}`,
      },
      accountName: facts.accountName,
      newClientUrl: null,
    };
  }
  // With no account there is nothing to start the client from: the account comes first. A view
  // only WMS cannot start one, so there is nothing to offer.
  if (!accountId || level !== 'full' || facts.coreCustomerId || !(await canEditDeal(ctx, itemId)))
    return HIDDEN_DEAL_WMS_CLIENT;
  return {
    show: true,
    client: null,
    accountName: facts.accountName,
    newClientUrl: newWmsClientUrl(base, accountId),
  };
}

export async function startShipment(ctx: ServiceContext, itemId: string) {
  return inTransaction(ctx, async (scope) => issueShipment(scope, itemId));
}

async function issueShipment(ctx: ServiceContext, itemId: string) {
  const { board } = await requireItem(ctx, itemId, 'write');
  const state = await resolveDealWmsClient(ctx, itemId);
  if (!ctx.userId || !state.client || !state.canOrder)
    throw new BadRequestError('Check the won deal, customer and WMS access.');
  const facts = await dealFacts(ctx.db as unknown as DealFactsExecutor, ctx.orgId, itemId);
  const customerId = facts?.coreCustomerId;
  if (
    !customerId ||
    customerId !== state.matchedCustomerId ||
    !facts?.accountItemId ||
    !(await canReadItem(ctx, facts.accountItemId))
  )
    throw new BadRequestError('Link a customer first.');
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const req = await acceptWonDeal(ctx.db, who, { dealId: itemId, boardId: board.id, customerId }, (payload) =>
    requestOrder(ctx.db, {
      ...who,
      source: 'deal',
      sourceId: payload.dealId,
      customerId: payload.customerId,
    }),
  );
  if (!req) throw new BadRequestError('Check the customer or an existing order request.');
  return {
    url:
      wmsBase() +
      (req.target_id
        ? '/orders/' + req.target_id
        : '/orders/new?orderRequest=' + req.id + '&clientId=' + customerId),
  };
}

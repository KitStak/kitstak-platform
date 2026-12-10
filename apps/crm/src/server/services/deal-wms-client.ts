/**
 * F-29: after a deal is won, offer to start the WMS client from its CRM account (or show the one
 * it is linked to), so the client is not typed again in the warehouse. Read only: the WMS makes the
 * client and writes the link when the person saves it there.
 */
import 'server-only';
import { dealFacts, type Executor as DealFactsExecutor } from '@kitstak/db/crm-deal-facts';
import { orgModuleFlags } from '@/server/entitlements';
import { HIDDEN_DEAL_WMS_CLIENT, newWmsClientUrl, type DealWmsClientDto } from '@/lib/deal-wms-client';
import { requireItem } from './access';
import type { ServiceContext } from './context';
import { canReadItem, linkedCustomer, wmsBase } from './wms-activity';

export async function getDealWmsClient(ctx: ServiceContext, itemId: string): Promise<DealWmsClientDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if (board.kind !== 'deals' || item.parentItemId !== null || item.deletedAt !== null)
    return HIDDEN_DEAL_WMS_CLIENT;
  if (!(await orgModuleFlags(ctx.orgId)).wms) return HIDDEN_DEAL_WMS_CLIENT;
  const facts = await dealFacts(ctx.db as unknown as DealFactsExecutor, ctx.orgId, item.id).catch(() => null);
  if (!facts?.won) return HIDDEN_DEAL_WMS_CLIENT;
  // An account the caller cannot read is treated as no account, so its existence does not leak.
  const accountId =
    facts.accountItemId && (await canReadItem(ctx, facts.accountItemId)) ? facts.accountItemId : null;
  const base = wmsBase();
  const client = accountId ? await linkedCustomer(ctx, accountId) : null;
  if (client) {
    return {
      show: true,
      client: {
        code: client.code,
        name: client.name,
        url: `${base}/clients/${encodeURIComponent(client.id)}`,
      },
      accountName: facts.accountName,
      newClientUrl: null,
    };
  }
  // With no account there is nothing to start the client from: the account comes first.
  if (!accountId) return HIDDEN_DEAL_WMS_CLIENT;
  return {
    show: true,
    client: null,
    accountName: facts.accountName,
    newClientUrl: newWmsClientUrl(base, accountId),
  };
}

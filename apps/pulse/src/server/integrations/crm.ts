/**
 * CRM reader: deals (with the board's own "won" rule) and accounts, for this organization only and
 * only on boards the reader may be shown (`crm-viewer.ts`).
 * Read only, fail soft: when CRM is not licensed, not installed, or anything goes wrong, every
 * function answers with an empty list. Pulse never writes into `crm.*`.
 */
import {
  readDealSummaries,
  readAccountSummaries,
  type CrmDealSummary,
  type CrmAccountSummary,
  type DealSelection,
} from '@kitstak/db/crm-read';
import 'server-only';
import type { SiblingUse } from '@kitstak/entitlements';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { integrationAvailability, tableExists, siblingDb } from './detect';
import { crmItemsVisible } from './crm-viewer';
import { logSoftFail } from './log';

export interface CrmDeal extends CrmDealSummary {
  readonly path: string;
}
export interface CrmAccount extends CrmAccountSummary {
  readonly path: string;
}
function withPath(ctx: DomainContext) {
  return <T extends CrmDealSummary | CrmAccountSummary>(row: T) => ({
    ...row,
    path: `/${ctx.orgSlug}/boards/${row.boardId}?item=${row.id}`,
  });
}
async function dealRows(ctx: DomainContext, selection: DealSelection): Promise<CrmDeal[]> {
  const found = await readDealSummaries(
    siblingDb,
    ctx.orgId,
    await tableExists('crm.customer_links'),
    selection,
    await crmItemsVisible(ctx),
  );
  return found.map(withPath(ctx));
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * CRM allows the use and its tables are here (CR-4). The default is `write`: syncs, the link
 * dialog and a job made from a deal need full access. Only a pure display read passes `read`.
 */
export const crmReady = scoped(async function crmReady(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  try {
    if (!(await integrationAvailability(ctx, use)).crm) return false;
    return (
      (await tableExists('crm.items')) &&
      (await tableExists('crm.boards')) &&
      (await tableExists('crm.columns'))
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.crmReady', error);
    return false;
  }
});

/**
 * Deals by id. Ids that are not uuids are ignored, so one odd id cannot break a read. `use` is
 * `write` unless the caller only shows the deals (`crmReady`).
 */
export const getDeals = scoped(async function getDeals(
  ctx: DomainContext,
  ids: readonly string[],
  use: SiblingUse = 'write',
): Promise<CrmDeal[]> {
  if (!ids.some((id) => UUID.test(id)) || !(await crmReady(ctx, use))) return [];
  try {
    return await dealRows(ctx, { kind: 'ids', ids });
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.getDeals', error);
    return [];
  }
});

/** Won deals, newest close date first. */
export const listWonDeals = scoped(async function listWonDeals(
  ctx: DomainContext,
  options: { limit?: number; sinceDays?: number } = {},
): Promise<CrmDeal[]> {
  if (!(await crmReady(ctx))) return [];
  try {
    return await dealRows(ctx, { ...options, kind: 'won' });
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.listWonDeals', error);
    return [];
  }
});

/** Deals whose name or account matches the text, won deals first. */
export const searchDeals = scoped(async function searchDeals(
  ctx: DomainContext,
  query: string,
  limit = 12,
): Promise<CrmDeal[]> {
  if (!(await crmReady(ctx))) return [];
  try {
    return await dealRows(ctx, { kind: 'search', query, limit });
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.searchDeals', error);
    return [];
  }
});

/**
 * Accounts by id, with the health label and the shared customer id when the account has one.
 * `use` is `write` unless the caller only shows the accounts (`crmReady`).
 */
export const getAccounts = scoped(async function getAccounts(
  ctx: DomainContext,
  ids: readonly string[],
  use: SiblingUse = 'write',
): Promise<CrmAccount[]> {
  if (!ids.some((id) => UUID.test(id)) || !(await crmReady(ctx, use))) return [];
  try {
    const found = await readAccountSummaries(
      siblingDb,
      ctx.orgId,
      await tableExists('crm.customer_links'),
      ids,
      await crmItemsVisible(ctx),
    );
    return found.map(withPath(ctx));
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.getAccounts', error);
    return [];
  }
});

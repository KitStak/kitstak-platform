/**
 * The CRM board rule for Pulse (AZ-03, F-173): a person links, finds and reads a CRM deal or account
 * here only when the CRM itself would show them its board. The rule and its inputs are in
 * `@kitstak/db/crm-viewer`, which Projects shares. Syncs and other callers with no person read
 * every board.
 */
import 'server-only';
import type { SQL } from 'drizzle-orm';
import { requestAddress } from '@kitstak/auth/request-address';
import { domainAccess } from '@kitstak/capabilities';
import type { Executor } from '@kitstak/db/crm-deal-facts';
import type { CrmBoardViewer } from '@kitstak/db/crm-read';
import {
  CRM_RECORD_UNAVAILABLE,
  crmVisibleItems,
  loadCrmViewer,
  visibleCrmItems,
  visibleCrmRecords,
} from '@kitstak/db/crm-viewer';
import { parseOrgRole } from '@/lib/permissions';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { invalid } from '@/server/errors';
import { siblingDb, tableExists } from './detect';
import { logSoftFail } from './log';

const viewers = new WeakMap<DomainContext, Promise<CrmBoardViewer>>();
const reader = siblingDb as unknown as Executor;

/** The CRM viewer for this request. Read once per context; a failed read is never a grant. */
function crmViewer(ctx: DomainContext): Promise<CrmBoardViewer> {
  let viewer = viewers.get(ctx);
  if (!viewer) {
    viewer = loadCrmViewer(reader, ctx, {
      parseOrgRole,
      clientIp: requestAddress,
      can: (who, permission) => domainAccess('crm', who, permission, { orgId: ctx.orgId }).allow,
    });
    viewers.set(ctx, viewer);
  }
  return viewer;
}

/** WHERE fragment for the CRM boards (alias `b`) whose items this reader may be shown. */
export const crmItemsVisible = scoped(async function crmItemsVisible(ctx: DomainContext): Promise<SQL> {
  return crmVisibleItems(await crmViewer(ctx));
});

/** Ids among these that are live deals, or accounts, this reader may be shown. */
export const linkableCrmRecords = scoped(async function linkableCrmRecords(
  ctx: DomainContext,
  type: 'crm_deal' | 'crm_account',
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0 || !(await tableExists('crm.items'))) return new Set();
  return visibleCrmRecords(reader, await crmViewer(ctx), ids, type === 'crm_deal' ? 'deal' : 'account');
});

/**
 * Refuses a new link to a CRM deal or account that is not there or that this reader may not be
 * shown. Both get the same words, so a refusal never confirms that a hidden record exists.
 */
export const assertCrmRecordVisible = scoped(async function assertCrmRecordVisible(
  ctx: DomainContext,
  type: 'crm_deal' | 'crm_account',
  id: string,
  field: string,
): Promise<void> {
  if (!(await linkableCrmRecords(ctx, type, [id.trim()])).has(id.trim().toLowerCase()))
    throw invalid(CRM_RECORD_UNAVAILABLE, { [field]: CRM_RECORD_UNAVAILABLE });
});

/**
 * The stored links this reader may be shown. A link keeps a copy of the record's name, so a CRM link
 * is left out when its record is on a board the person may not see, or is gone and nothing says
 * which board it was on. A person who reads every CRM board sees every link.
 */
export const readableLinks = scoped(async function readableLinks<
  T extends { readonly targetType: string; readonly targetId: string },
>(ctx: DomainContext, links: readonly T[]): Promise<T[]> {
  const isCrm = (link: T) => link.targetType === 'crm_deal' || link.targetType === 'crm_account';
  const crm = links.filter(isCrm);
  if (crm.length === 0) return [...links];
  try {
    const viewer = await crmViewer(ctx);
    if (viewer.readAll && viewer.items) return [...links];
    // Also the answer of a failed look, so it hides the links and never shows them.
    if (!(await tableExists('crm.items'))) return links.filter((link) => !isCrm(link));
    const seen = await visibleCrmItems(
      reader,
      viewer,
      crm.map((link) => link.targetId),
    );
    return links.filter((link) => !isCrm(link) || seen.has(link.targetId.toLowerCase()));
  } catch (error) {
    logSoftFail(ctx.orgId, 'crm.readableLinks', error);
    return links.filter((link) => !isCrm(link));
  }
});

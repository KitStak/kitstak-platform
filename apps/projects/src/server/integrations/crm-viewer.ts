/**
 * Who is reading CRM rows from Projects, for the CRM board rule (AZ-03, F-137). A person sees a CRM
 * deal, account, contact or update in Projects only when the CRM itself would show them its board.
 * The rule and its inputs are in `@kitstak/db/crm-viewer`, which Pulse shares.
 */
import 'server-only';
import type { SQL } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import type { CrmBoardViewer } from '@kitstak/db/crm-read';
import { crmVisibleItems, loadCrmViewer, visibleCrmItems, visibleCrmLinks } from '@kitstak/db/crm-viewer';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import type { IntegrationLinkDTO } from '@/lib/types';
import { db } from '@/server/db';
import type { IntegrationLink } from '@/server/db/schema';
import { toIntegrationLinkDTO, type DomainContext } from '@/server/domain/_shared';

const viewers = new WeakMap<DomainContext, Promise<CrmBoardViewer>>();

/** The CRM viewer for this request. Read once per context; a failed read is never a grant. */
export function crmViewer(ctx: DomainContext): Promise<CrmBoardViewer> {
  let viewer = viewers.get(ctx);
  if (!viewer) {
    viewer = loadCrmViewer(db, ctx, {
      parseOrgRole,
      can: (who, permission) => domainAccess('crm', who, permission, { orgId: ctx.orgId }).allow,
    });
    viewers.set(ctx, viewer);
  }
  return viewer;
}

/** Ids among `itemIds` that sit on a board this reader may be shown. */
export async function visibleCrmItemIds(
  ctx: DomainContext,
  itemIds: readonly string[],
  executor: Pick<typeof db, 'execute'> = db,
): Promise<Set<string>> {
  return visibleCrmItems(executor, await crmViewer(ctx), itemIds);
}

const CRM_LINK_TYPES: ReadonlySet<string> = new Set(['crm_item', 'crm_deal', 'crm_account']);

/**
 * The stored links, or events about them, this reader may be shown (F-195): a CRM record's kept name
 * goes only to people the CRM would show the record to. A failed look hides the CRM links and never
 * shows them.
 */
export async function readableCrmLinks<T>(
  ctx: DomainContext,
  links: readonly T[],
  target: (link: T) => { readonly type: string; readonly id: string } | null,
): Promise<T[]> {
  const crmItemId = (link: T) => {
    const to = target(link);
    return to && CRM_LINK_TYPES.has(to.type) ? to.id : null;
  };
  if (links.every((link) => crmItemId(link) === null)) return [...links];
  try {
    return await visibleCrmLinks(db, await crmViewer(ctx), links, crmItemId);
  } catch (error) {
    console.error('[crm] stored links could not be checked', error);
    return links.filter((link) => crmItemId(link) === null);
  }
}

/** The rows of `pm.integration_links` this reader may be shown. */
export async function readableLinkDTOs(
  ctx: DomainContext,
  rows: readonly IntegrationLink[],
): Promise<IntegrationLinkDTO[]> {
  const shown = await readableCrmLinks(ctx, rows, (row) => ({ type: row.targetType, id: row.targetId }));
  return shown.map(toIntegrationLinkDTO);
}

/**
 * WHERE fragment for CRM boards (alias `b`) whose items this reader may be shown. False for a
 * person who does not hold `crm.items.read`.
 */
export async function crmItemsVisible(ctx: DomainContext): Promise<SQL> {
  return crmVisibleItems(await crmViewer(ctx));
}

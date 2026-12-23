/**
 * Who is reading CRM rows from Projects, for the CRM board rule (AZ-03, F-137). A person sees a CRM
 * deal, account, contact or update in Projects only when the CRM itself would show them its board.
 * The rule and its inputs are in `@kitstak/db/crm-viewer`, which Pulse shares.
 */
import 'server-only';
import type { SQL } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import type { CrmBoardViewer } from '@kitstak/db/crm-read';
import { crmVisibleItems, loadCrmViewer, visibleCrmItems } from '@kitstak/db/crm-viewer';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';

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

/**
 * WHERE fragment for CRM boards (alias `b`) whose items this reader may be shown. False for a
 * person who does not hold `crm.items.read`.
 */
export async function crmItemsVisible(ctx: DomainContext): Promise<SQL> {
  return crmVisibleItems(await crmViewer(ctx));
}

/**
 * Who is reading CRM rows from Projects, for the CRM board rule (AZ-03, F-137). A person sees a CRM
 * deal, account, contact or update in Projects only when the CRM itself would show them its board.
 * The rule and its inputs are in `@kitstak/db/crm-viewer`, which Pulse shares.
 */
import 'server-only';
import type { SQL } from 'drizzle-orm';
import { requestAddress } from '@kitstak/auth/request-address';
import { domainAccess } from '@kitstak/capabilities';
import type { CrmBoardViewer } from '@kitstak/db/crm-read';
import {
  CRM_RECORD_NAME,
  crmRecordReaders,
  crmVisibleItems,
  isCrmLinkType,
  loadCrmViewer,
  visibleCrmItems,
  type CrmViewerParts,
} from '@kitstak/db/crm-viewer';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import type { IntegrationLinkDTO } from '@/lib/types';
import { db } from '@/server/db';
import type { IntegrationLink } from '@/server/db/schema';
import { toIntegrationLinkDTO, type DomainContext } from '@/server/domain/_shared';

const viewers = new WeakMap<DomainContext, Promise<CrmBoardViewer>>();

const parts: CrmViewerParts = {
  parseOrgRole,
  clientIp: requestAddress,
  can: (who, permission) => domainAccess('crm', who, permission, { orgId: who.orgId }).allow,
};

/** The CRM viewer for this request. Read once per context; a failed read is never a grant. */
export function crmViewer(ctx: DomainContext): Promise<CrmBoardViewer> {
  let viewer = viewers.get(ctx);
  if (!viewer) {
    viewer = loadCrmViewer(db, ctx, parts);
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

/** A record another record points at, as a link or a history event stores it. */
export interface LinkTarget {
  readonly type: string;
  readonly id: string;
}

/**
 * Which of these stored targets this reader must not see the details of (F-195). A link keeps a copy
 * of the CRM record's name, stage and address; only people the CRM would show the record to see
 * them. A person who reads every CRM board sees them all, also of a record that is gone. A failed
 * look hides every CRM record and never shows one.
 */
export async function hiddenCrmTargets(
  ctx: DomainContext,
  targets: readonly (LinkTarget | null)[],
): Promise<(target: LinkTarget | null) => boolean> {
  const ids = targets.flatMap((target) => (target && isCrmLinkType(target.type) ? [target.id] : []));
  if (ids.length === 0) return () => false;
  let shown = new Set<string>();
  try {
    const viewer = await crmViewer(ctx);
    if (viewer.readAll && viewer.items) return () => false;
    shown = await visibleCrmItems(db, viewer, ids);
  } catch (error) {
    console.error('[crm] stored links could not be checked', error);
  }
  return (target) => target !== null && isCrmLinkType(target.type) && !shown.has(target.id.toLowerCase());
}

/**
 * Who among the people a notice goes to may read the name of this CRM record (F-199). In a transaction
 * of its own, so a failed look costs the names and not the notices.
 */
export async function crmNameReaders(
  ctx: DomainContext,
  itemId: string,
  userIds: readonly string[],
): Promise<ReadonlySet<string>> {
  try {
    return await db.transaction((tx) => crmRecordReaders(tx, { orgId: ctx.orgId, itemId, userIds }, parts));
  } catch (error) {
    console.error('[crm] the readers of a notice could not be checked', error);
    return new Set();
  }
}

/** The rows of `pm.integration_links` as this reader may see them: a hidden CRM record has no details. */
export async function readableLinkDTOs(
  ctx: DomainContext,
  rows: readonly IntegrationLink[],
): Promise<IntegrationLinkDTO[]> {
  const targetOf = (row: IntegrationLink) => ({ type: row.targetType, id: row.targetId });
  const hidden = await hiddenCrmTargets(ctx, rows.map(targetOf));
  return rows.map((row) => {
    const link = toIntegrationLinkDTO(row);
    return hidden(targetOf(row))
      ? { ...link, title: CRM_RECORD_NAME, status: null, url: null, meta: {} }
      : link;
  });
}

/**
 * WHERE fragment for CRM boards (alias `b`) whose items this reader may be shown. False for a
 * person who does not hold `crm.items.read`.
 */
export async function crmItemsVisible(ctx: DomainContext): Promise<SQL> {
  return crmVisibleItems(await crmViewer(ctx));
}

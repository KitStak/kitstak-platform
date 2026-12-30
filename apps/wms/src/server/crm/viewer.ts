/**
 * What one person may see in the CRM, read on the server for the CRM parts of a warehouse client: the client
 * page's CRM card, its account pickers and the client panel. The board rule is the CRM's own (`crmVisibleBoards`).
 */
import { sql, type SQL } from 'drizzle-orm';
import { requestAddress } from '@kitstak/auth/request-address';
import { domainAccess } from '@kitstak/capabilities';
import { crmBoardAllowsWrite, crmBoardViewer, crmVisibleBoards } from '@kitstak/db/crm-read';
import { crmNetworkAllows } from '@kitstak/db/crm-viewer';
import { resolveAppAssignments, templateAssignment, usesCoreRoles } from '@kitstak/db/member-roles';
import { isSuspendedMembership, unscopedAssignments } from '@kitstak/permissions/effective';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import type { AppDb } from '@/server/api/db';
import { rowsOf } from '@/server/db/sql';

export interface CrmReader {
  readonly orgId: string;
  readonly userId: string;
}

/**
 * The person's CRM roles: their Core role rows when CRM reads them, else the CRM template of their
 * organization membership, as CRM itself decides. A suspended or missing membership grants nothing, and nor
 * does a request from an address the network allow list of the CRM turns away (F-258).
 */
export async function crmMember(db: AppDb, who: CrmReader) {
  const [member] = rowsOf<{ role: string }>(
    await db.execute(
      sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
    ),
  );
  const membership = parseOrgRole(member?.role);
  if (!member?.role || isSuspendedMembership(member.role) || !membership) return null;
  if (!(await crmNetworkAllows(db as never, who.orgId, requestAddress))) return null;
  const legacy = member.role
    .split(',')
    .flatMap((role) => templateAssignment('crm', 'crm.' + role.trim()) ?? []);
  const roles = await resolveAppAssignments(db as never, { app: 'crm', ...who }, legacy);
  return { membership, roles };
}

export interface CrmView {
  /** The boards (alias `b`, from `crmRead.boards`) this person can open in the CRM. */
  readonly visible: SQL;
  /** Holds the CRM right to change items. A board can still be view only for them: ask `mayWrite`. */
  readonly writes: boolean;
  /** May they change an item on a visible board where their board role is `boardRole`? */
  readonly mayWrite: (boardRole: string | null) => boolean;
}

/** What this person may see and change in the CRM. Null when they may read no CRM records. */
export async function crmViewOf(db: AppDb, who: CrmReader): Promise<CrmView | null> {
  const member = await crmMember(db, who);
  if (!member) return null;
  const session = {
    kind: 'session',
    ...who,
    assignments: unscopedAssignments(member.roles.filter((grant) => grant.app === 'crm')),
  } as const;
  const can = (permission: string) => domainAccess('crm', session, permission, { orgId: who.orgId }).allow;
  const viewer = crmBoardViewer({
    ...who,
    membership: member.membership,
    coreRoles: usesCoreRoles('crm'),
    assignments: member.roles,
    can,
  });
  if (!viewer.items) return null;
  const writes = can('crm.items.write');
  return {
    visible: crmVisibleBoards(viewer),
    writes,
    mayWrite: (boardRole) => writes && crmBoardAllowsWrite({ admin: viewer.readAll, boardRole }),
  };
}

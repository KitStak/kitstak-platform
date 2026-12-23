/**
 * What one person may see in the CRM, read on the server for the CRM parts of a warehouse client: the client
 * page's CRM card, its account pickers and the client panel. The board rule is the CRM's own (`crmVisibleBoards`).
 */
import { sql, type SQL } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import { crmBoardViewer, crmVisibleBoards } from '@kitstak/db/crm-read';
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
 * organization membership, as CRM itself decides. A suspended or missing membership grants nothing.
 */
export async function crmMember(db: AppDb, who: CrmReader) {
  const [member] = rowsOf<{ role: string }>(
    await db.execute(
      sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
    ),
  );
  const membership = parseOrgRole(member?.role);
  if (!member?.role || isSuspendedMembership(member.role) || !membership) return null;
  const legacy = member.role
    .split(',')
    .flatMap((role) => templateAssignment('crm', 'crm.' + role.trim()) ?? []);
  const roles = await resolveAppAssignments(db as never, { app: 'crm', ...who }, legacy);
  return { membership, roles };
}

/** The boards (alias `b`, from `crmRead.boards`) this person can open in the CRM. Null when they may read no CRM records. */
export async function crmBoardsOf(db: AppDb, who: CrmReader): Promise<SQL | null> {
  const member = await crmMember(db, who);
  if (!member) return null;
  const session = {
    kind: 'session',
    ...who,
    assignments: unscopedAssignments(member.roles.filter((grant) => grant.app === 'crm')),
  } as const;
  const viewer = crmBoardViewer({
    ...who,
    membership: member.membership,
    coreRoles: usesCoreRoles('crm'),
    assignments: member.roles,
    can: (permission) => domainAccess('crm', session, permission, { orgId: who.orgId }).allow,
  });
  return viewer.items ? crmVisibleBoards(viewer) : null;
}

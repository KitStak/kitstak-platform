/**
 * Who is reading CRM rows from Projects, for the CRM board rule (AZ-03, F-137). A person sees a CRM
 * deal, account, contact or update in Projects only when the CRM itself would show them its board.
 *
 * The inputs are the ones the home page search uses for the same person: their CRM role templates
 * (or their organization role while the CRM does not use Core roles) and the CRM read permissions.
 * A person who holds no CRM read permission is shown no CRM row here.
 *
 * Jobs, automations and integrations act for the organization, not for a person, and keep reading
 * every board, as the CRM does for a caller with no user.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import { crmBoardViewer, crmRead, crmVisibleBoards, type CrmBoardViewer } from '@kitstak/db/crm-read';
import { resolveAppAssignments, templateAssignment, usesCoreRoles } from '@kitstak/db/member-roles';
import { unscopedAssignments } from '@kitstak/permissions/effective';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';

const viewers = new WeakMap<DomainContext, Promise<CrmBoardViewer>>();

async function load(ctx: DomainContext): Promise<CrmBoardViewer> {
  const { orgId, userId } = ctx;
  if (ctx.actorKind !== 'user')
    return { orgId, userId, role: 'owner', readAll: true, boards: true, items: true };
  // The organization membership, read here: with Core roles for Projects `ctx.orgRole` is the
  // person's Projects role, and the CRM rule goes by the organization role.
  const found = await db.execute<{ role: string }>(sql`
    select role from core.member where organization_id = ${orgId} and user_id = ${userId} limit 1`);
  const raw = found.rows[0]?.role;
  const membership = parseOrgRole(raw);
  if (!membership) return { orgId, userId, role: 'guest', readAll: false, boards: false, items: false };
  const legacy = (raw ?? '')
    .split(',')
    .map((part) => templateAssignment('crm', 'crm.' + part.trim()))
    .filter((grant) => grant != null);
  const loaded = await resolveAppAssignments(db, { app: 'crm', orgId, userId }, legacy);
  const who = {
    kind: 'session',
    orgId,
    userId,
    assignments: unscopedAssignments(loaded.filter((grant) => grant.app === 'crm')),
  } as const;
  return crmBoardViewer({
    orgId,
    userId,
    membership,
    coreRoles: usesCoreRoles('crm'),
    assignments: loaded,
    can: (permission) => domainAccess('crm', who, permission, { orgId }).allow,
  });
}

/** The CRM viewer for this request. Read once per context; a failed read is never a grant. */
export function crmViewer(ctx: DomainContext): Promise<CrmBoardViewer> {
  let viewer = viewers.get(ctx);
  if (!viewer) {
    viewer = load(ctx);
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
  const valid = itemIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (valid.length === 0) return new Set();
  const visible = await crmItemsVisible(ctx);
  const result = await executor.execute<{ id: string }>(sql`
    select i.id::text as id
      from ${crmRead.items(ctx.orgId)} i join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id
     where i.org_id = ${ctx.orgId}::uuid and i.id = any(${sql.param(valid)}::uuid[]) and i.deleted_at is null
       and ${visible}`);
  return new Set(result.rows.map((row) => row.id));
}

/**
 * WHERE fragment for CRM boards (alias `b`) whose items this reader may be shown. False for a
 * person who does not hold `crm.items.read`.
 */
export async function crmItemsVisible(ctx: DomainContext): Promise<SQL> {
  const viewer = await crmViewer(ctx);
  return viewer.items ? crmVisibleBoards(viewer) : sql`false`;
}

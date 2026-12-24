/**
 * Who opens an entity panel in Projects, as the panel resolver reads them (UX-09, T-25): the organization's
 * plan and switches, and the person's roles in Projects, Core, CRM and the warehouse. Everything is read on the
 * server for this request; nothing comes from the browser. An app whose roles cannot be read grants nothing,
 * so its section does not show.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { anyPlace, panelActor, panelTenant } from '@kitstak/capabilities/entity-panel';
import type { Actor, Tenant } from '@kitstak/capabilities';
import { resolveAppAssignments, templateAssignment } from '@kitstak/db/member-roles';
import { wmsClientAssignments as readWmsClient, type WmsClientReach } from '@kitstak/db/wms-client-access';
import { getModuleAccess, MODULES, type EntitlementsDb, type ModuleAccess } from '@kitstak/entitlements';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import type { RoleAssignment } from '@kitstak/permissions';
import { isSuspendedMembership } from '@kitstak/permissions/effective';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';

type Who = Pick<DomainContext, 'orgId' | 'userId'>;

/** The organization's plan level in every app and its capability switches. */
export async function panelOrg(orgId: string): Promise<Tenant> {
  const levels = await Promise.all(
    MODULES.map(async (app): Promise<[string, ModuleAccess]> => [
      app,
      offlineEntitlements() ? 'full' : await getModuleAccess(db as unknown as EntitlementsDb, orgId, app),
    ]),
  );
  const switches = await db.execute<{ capability: string; enabled: boolean }>(
    sql`select capability, enabled from core.capability_settings where org_id = ${orgId}::uuid`,
  );
  return panelTenant(
    orgId,
    Object.fromEntries(levels),
    switches.rows.map((row) => [row.capability, row.enabled === true] as const),
  );
}

/** The person's own Projects and Core roles, as the request already loaded them. */
export function hostAssignments(ctx: DomainContext): RoleAssignment[] {
  const projects = ctx.assignments ?? [templateAssignment('projects', 'projects.' + ctx.orgRole)];
  return [...(ctx.coreAssignments ?? []), ...projects.flatMap((grant) => (grant ? [grant] : []))];
}

/**
 * The person's CRM roles: their Core role rows when CRM reads them, else the CRM template of their
 * organization membership, as CRM itself decides. A suspended or missing membership grants nothing.
 */
export async function crmAssignments(who: Who): Promise<readonly RoleAssignment[]> {
  const member = await db.execute<{ role: string }>(
    sql`select role from core.member where organization_id = ${who.orgId} and user_id = ${who.userId} limit 1`,
  );
  const raw = member.rows[0]?.role;
  if (!raw || isSuspendedMembership(raw)) return [];
  const fallback = raw.split(',').flatMap((role) => templateAssignment('crm', 'crm.' + role.trim()) ?? []);
  return resolveAppAssignments(db, { orgId: who.orgId, userId: who.userId, app: 'crm' }, fallback);
}

/**
 * The person's warehouse roles for one client, by the shared WMS rule (`@kitstak/db/wms-client-access`). A client
 * belongs to no warehouse, so `roles` count in any warehouse the person reaches. A failed read grants nothing.
 */
export async function wmsClientAssignments(
  who: Who,
  schema: string,
  clientId: string,
): Promise<WmsClientReach> {
  const reach = await readWmsClient(db, who, schema, clientId, (error) =>
    console.error('[projects] entity panel warehouse roles read failed', error),
  );
  return { ...reach, roles: anyPlace(reach.roles, 'wms', ['warehouse']) };
}

/** The apps whose roles this server reads for a record. */
const READ_APPS: ReadonlySet<string> = new Set(['projects', 'crm', 'wms', 'pulse']);

/**
 * The signed in person for the resolver. `read` are the roles this server read for the record: the person's
 * project roles on the record's projects, and their roles in the record's other apps.
 */
export function panelUser(ctx: DomainContext, read: readonly RoleAssignment[]): Actor {
  return panelActor(
    { orgId: ctx.orgId, userId: ctx.userId },
    // Only Projects and Core roles come from the request; a sibling role never arrives under their name.
    [
      ...hostAssignments(ctx).filter((a) => a.app === 'projects' || a.app === 'core' || a.app === 'portal'),
      ...read.filter((a) => READ_APPS.has(a.app)),
    ],
  );
}

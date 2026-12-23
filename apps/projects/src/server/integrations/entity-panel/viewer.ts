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
import { resolveAppAssignments, templateAssignment, usesCoreRoles } from '@kitstak/db/member-roles';
import { wmsAssignments, wmsWarehouseAccess } from '@kitstak/db/wms-access';
import { assertWmsSchemaName, wmsTable } from '@kitstak/db/wms-tenants';
import { getModuleAccess, MODULES, type EntitlementsDb, type ModuleAccess } from '@kitstak/entitlements';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import type { RoleAssignment } from '@kitstak/permissions';
import { holds, isSuspendedMembership } from '@kitstak/permissions/effective';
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

/** Which CRM boards the person reaches: all of them, those open to members, or only boards they are on. */
export type CrmReach = 'all' | 'member' | 'guest';

/** The same rule as the CRM board list: owners and admins who may read every board do; a guest sees only their boards. */
export function crmReach(assignments: readonly RoleAssignment[]): CrmReach {
  const roles = assignments
    .filter((a) => a.app === 'crm' && a.permissions.length > 0)
    .filter((a) => Object.values(a.scopes ?? {}).every((value) => value === 'all'))
    .map((a) => a.role);
  const top = roles.includes('crm.owner') || roles.includes('crm.admin');
  if (top && holds({ assignments }, 'crm.boards.read_all')) return 'all';
  return roles.some((role) => ['crm.owner', 'crm.admin', 'crm.member', 'crm.viewer'].includes(role))
    ? 'member'
    : 'guest';
}

const WMS_IDENTITY_TABLES = [
  'user_profiles',
  'users',
  'user_roles',
  'roles',
  'role_permissions',
  'user_clients',
];

interface WmsIdentityRow extends Record<string, unknown> {
  legacy_role: string | null;
  has_profile: boolean;
  all_clients: boolean | null;
  inactive: boolean;
  role_count: number;
  granted: unknown;
  restrictions: unknown;
  client: boolean;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.flat().filter((item): item is string => typeof item === 'string') : [];

/**
 * The person's warehouse roles for one client, by the same rule as the WMS. The warehouse's own identity
 * tables bound everyone, on Core roles too (`wmsWarehouseAccess`, `intersectScope` in the WMS): an active user
 * with a profile, and the client in their client list. Then the roles: on Core roles their rows there, where a
 * row that names no warehouse or no client grants nothing (a client belongs to no warehouse, so a role limited
 * to some warehouses counts); otherwise the warehouse's own roles (`wmsAssignments`), limited to this client.
 * A missing table or a failed read grants nothing.
 */
export async function wmsClientAssignments(
  who: Who,
  schema: string,
  clientId: string,
): Promise<readonly RoleAssignment[]> {
  try {
    const present = await db.execute<{ ok: boolean }>(
      sql`select (${sql.join(
        WMS_IDENTITY_TABLES.map(
          (table) => sql`to_regclass(${`"${assertWmsSchemaName(schema)}".${table}`}) is not null`,
        ),
        sql` and `,
      )}) as ok`,
    );
    if (present.rows[0]?.ok !== true) return [];
    const t = (table: string) => wmsTable(schema, table);
    const mine = sql`ur.user_id::text = ${who.userId}`;
    const found = await db.execute<WmsIdentityRow>(sql`
      select p.legacy_role, (p.user_id is not null) as has_profile, p.all_clients,
             exists (select 1 from ${t('users')} u where u.id::text = ${who.userId} and u.is_active = false) as inactive,
             (select count(*)::int from ${t('user_roles')} ur join ${t('roles')} r on r.id = ur.role_id where ${mine}) as role_count,
             (select coalesce(jsonb_agg(rp.permission), '[]'::jsonb)
                from ${t('user_roles')} ur join ${t('roles')} r on r.id = ur.role_id
                join ${t('role_permissions')} rp on rp.role_id = r.id where ${mine}) as granted,
             (select coalesce(jsonb_agg(coalesce(r.restrictions::jsonb, '[]'::jsonb)), '[]'::jsonb)
                from ${t('user_roles')} ur join ${t('roles')} r on r.id = ur.role_id where ${mine}) as restrictions,
             exists (select 1 from ${t('user_clients')} uc
                      where uc.user_id::text = ${who.userId} and uc.client_id::text = ${clientId}) as client
        from (select 1) one left join ${t('user_profiles')} p on p.user_id::text = ${who.userId}`);
    const row = found.rows[0];
    if (!row) return [];
    const access = wmsWarehouseAccess(
      row.has_profile ? row : null,
      row.inactive ? { isActive: false } : null,
    );
    if (!access.ok) return [];
    if (row.all_clients !== true && row.client !== true) return [];
    if (usesCoreRoles('wms')) {
      const rows = await resolveAppAssignments(db, { orgId: who.orgId, userId: who.userId, app: 'wms' }, []);
      return anyPlace(
        rows.map((a) => (a.scopes?.warehouse && a.scopes.client ? a : { ...a, permissions: [] })),
        'wms',
        ['warehouse'],
      );
    }
    // The warehouse keeps no scope on a role: the client list is the scope, and this client passed it.
    return wmsAssignments({
      legacyRole: row.legacy_role ?? '',
      hasProfile: true,
      roleCount: Number(row.role_count) || 0,
      granted: strings(row.granted),
      restrictions: [...new Set(strings(row.restrictions))],
    }).map((assignment) => ({ ...assignment, scopes: { client: [clientId] } }));
  } catch (error) {
    console.error('[projects] entity panel warehouse roles read failed', error);
    return [];
  }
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

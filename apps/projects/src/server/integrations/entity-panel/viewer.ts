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
import { wmsAssignments, wmsWarehouseAccess, wmsWarehouseReach } from '@kitstak/db/wms-access';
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

/**
 * The same rule as the CRM board list, read from registry ids: a person who may read every board does; one who
 * may read workspaces sees the boards open to members; anyone else (a guest) sees only boards they are on.
 * Only roles that cover the whole organization count.
 */
export function crmReach(assignments: readonly RoleAssignment[]): CrmReach {
  const wide = assignments
    .filter((a) => a.app === 'crm' && a.permissions.length > 0)
    .filter((a) => Object.values(a.scopes ?? {}).every((value) => value === 'all'));
  if (holds({ assignments: wide }, 'crm.boards.read_all')) return 'all';
  return holds({ assignments: wide }, 'crm.workspaces.read') ? 'member' : 'guest';
}

const WMS_IDENTITY_TABLES = [
  'user_profiles',
  'users',
  'user_roles',
  'roles',
  'role_permissions',
  'user_clients',
  'user_warehouses',
  'warehouses',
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
  linked: unknown;
  every: unknown;
}

/** A person's warehouse roles for one client of the warehouse. */
export interface WmsClientReach {
  /** For the resolver: the roles for this client, in any warehouse the person reaches. */
  readonly roles: readonly RoleAssignment[];
  /** The same roles, each with the warehouses it covers, for a check on one warehouse. */
  readonly placed: readonly RoleAssignment[];
  /** The warehouses the person reaches in the warehouse app itself (`getScope` there). */
  readonly warehouses: readonly string[];
}

const NO_REACH: WmsClientReach = { roles: [], placed: [], warehouses: [] };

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
): Promise<WmsClientReach> {
  try {
    const present = await db.execute<{ ok: boolean }>(
      sql`select (${sql.join(
        WMS_IDENTITY_TABLES.map(
          (table) => sql`to_regclass(${`"${assertWmsSchemaName(schema)}".${table}`}) is not null`,
        ),
        sql` and `,
      )}) as ok`,
    );
    if (present.rows[0]?.ok !== true) return NO_REACH;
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
                      where uc.user_id::text = ${who.userId} and uc.client_id::text = ${clientId}) as client,
             (select coalesce(jsonb_agg(uw.warehouse_id::text), '[]'::jsonb) from ${t('user_warehouses')} uw
               where uw.user_id::text = ${who.userId}) as linked,
             (select coalesce(jsonb_agg(w.id::text), '[]'::jsonb) from ${t('warehouses')} w) as every
        from (select 1) one left join ${t('user_profiles')} p on p.user_id::text = ${who.userId}`);
    const row = found.rows[0];
    if (!row) return NO_REACH;
    const access = wmsWarehouseAccess(
      row.has_profile ? row : null,
      row.inactive ? { isActive: false } : null,
    );
    if (!access.ok) return NO_REACH;
    if (row.all_clients !== true && row.client !== true) return NO_REACH;
    // The warehouse rule of the warehouse app: an admin reaches every warehouse, anyone else only their links.
    const linked = strings(row.linked);
    const reach = wmsWarehouseReach({ legacyRole: row.legacy_role ?? '', linkedCount: linked.length });
    const warehouses = reach === 'all' ? strings(row.every) : reach === 'linked' ? linked : [];
    if (warehouses.length === 0) return NO_REACH;
    if (usesCoreRoles('wms')) {
      const rows = (
        await resolveAppAssignments(db, { orgId: who.orgId, userId: who.userId, app: 'wms' }, [])
      ).map((a) => (a.scopes?.warehouse && a.scopes.client ? a : { ...a, permissions: [] }));
      return {
        roles: anyPlace(rows, 'wms', ['warehouse']),
        // A Core role can only narrow the warehouses the profile reaches.
        placed: rows.map((a) => {
          const named = a.scopes?.warehouse;
          if (!named) return a;
          const covered = named === 'all' ? warehouses : warehouses.filter((id) => named.includes(id));
          return { ...a, scopes: { ...a.scopes, warehouse: covered } };
        }),
        warehouses,
      };
    }
    // The warehouse keeps no scope on a role: the client list and the warehouse links are the scope.
    const roles = wmsAssignments({
      legacyRole: row.legacy_role ?? '',
      hasProfile: true,
      roleCount: Number(row.role_count) || 0,
      granted: strings(row.granted),
      restrictions: [...new Set(strings(row.restrictions))],
    });
    return {
      roles: roles.map((assignment) => ({ ...assignment, scopes: { client: [clientId] } })),
      placed: roles.map((assignment) => ({
        ...assignment,
        scopes: { client: [clientId], warehouse: warehouses },
      })),
      warehouses,
    };
  } catch (error) {
    console.error('[projects] entity panel warehouse roles read failed', error);
    return NO_REACH;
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

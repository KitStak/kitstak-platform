/**
 * What one person may do for one client of an organization's warehouse, read by an app next to the WMS (UX-09,
 * T-25). The rule is the WMS's own (`./wms-access`), over the warehouse's identity tables. The Projects entity
 * panel has the same read in `apps/projects/src/server/integrations/entity-panel/viewer.ts`; it moves here
 * once its open pull request has merged.
 */
import { sql } from 'drizzle-orm';
import type { RoleAssignment } from '@kitstak/permissions';
import { resolveAppAssignments, usesCoreRoles } from './member-roles';
import { queryRows, type Executor } from './programs/executor';
import { wmsAssignments, wmsWarehouseAccess, wmsWarehouseReach } from './wms-access';
import { assertWmsSchemaName, wmsTable } from './wms-tenants';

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

interface WmsIdentityRow {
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
  /**
   * The roles for this client. A Core role keeps the warehouses its row names: for a record that belongs to no
   * warehouse, pass these through `anyPlace(roles, 'wms', ['warehouse'])` first.
   */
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
 * A missing table or a failed read grants nothing; `onError` hears of the failed read.
 */
export async function wmsClientAssignments(
  db: Pick<Executor, 'execute'>,
  who: { readonly orgId: string; readonly userId: string },
  schema: string,
  clientId: string,
  onError?: (error: unknown) => void,
): Promise<WmsClientReach> {
  try {
    const present = await queryRows<{ ok: boolean }>(
      db,
      sql`select (${sql.join(
        WMS_IDENTITY_TABLES.map(
          (table) => sql`to_regclass(${`"${assertWmsSchemaName(schema)}".${table}`}) is not null`,
        ),
        sql` and `,
      )}) as ok`,
    );
    if (present[0]?.ok !== true) return NO_REACH;
    const t = (table: string) => wmsTable(schema, table);
    const mine = sql`ur.user_id::text = ${who.userId}`;
    const [row] = await queryRows<WmsIdentityRow>(
      db,
      sql`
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
        from (select 1) one left join ${t('user_profiles')} p on p.user_id::text = ${who.userId}`,
    );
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
        roles: rows,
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
    onError?.(error);
    return NO_REACH;
  }
}

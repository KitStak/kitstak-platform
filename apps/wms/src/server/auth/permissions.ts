/**
 * Permission resolution + checks (server).
 *
 * Effective permissions of a user:
 *   - legacy role `admin`  → every catalog key (owner/superuser; cannot be locked out);
 *   - has `user_roles` rows → union of their `role_permissions` (+ self-service keys);
 *   - no role rows yet     → `DEFAULT_ROLE_PERMISSIONS[users.role]` (pre-seed fallback),
 *     but ONLY for users with a `wms.user_profiles` row — a core user without a WMS
 *     profile (e.g. CRM-only) is an explicit DENY: zero permissions (auth review C1).
 * The rule is `wmsEffectivePermissions` in `@kitstak/db/wms-access`, shared with Portal search;
 * this file reads the rows for it.
 * Restrictions (carrier cost, carrier account data, rate shopping data) are the union of the
 * assigned roles' `restrictions`, applied by serializers through `redactFor`.
 */
import { eq, inArray } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { userProfiles } from '@kitstak/db/schema';
import {
  isWmsAdminRole,
  wmsAssignments,
  wmsEffectivePermissions,
  WMS_ADMIN_TEMPLATE,
} from '@kitstak/db/wms-access';
import { domainAccess } from '@kitstak/capabilities';
import { NAMES as WMS_NAMES } from '@kitstak/permissions/apps/wms';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { rolePermissions, roles, userRoles } from '@/server/db/schema';
import { resolveAppAssignments, usesCoreRoles } from '@kitstak/db/member-roles';
import { coveringAssignments, effectivePermissions, fieldDenies } from '@kitstak/permissions/effective';
import { CONTEXT_CLIENT_COOKIE, CONTEXT_WAREHOUSE_COOKIE, getScope, narrowScope, type Scope } from './scope';
import { LEGACY_USER_ROLES, ROLE_RESTRICTIONS } from '@/lib/enums';
import { getAppDb, type AppDb } from '@/server/api/db';
import { forbiddenError } from '@/server/api/errors';
import { isGlobalWmsAdmin } from './core-admin';
import { PERMISSION_KEYS, type PermissionKey } from './permission-catalog';
import { getSessionUser, type SessionUser } from './session';

export type Restriction = (typeof ROLE_RESTRICTIONS)[number];

export interface PermissionGrant {
  readonly permissions: ReadonlySet<PermissionKey>;
  readonly restrictions: readonly Restriction[];
  readonly roleKeys: readonly string[];
  /** Upper bound for both point lookups and list filters after intersecting Core grants. */
  readonly permissionScope?: Scope;
  /** The central role assignments the permissions come from (T-08). Set for every signed-in person. */
  readonly assignments?: readonly RoleAssignment[];
}

/** Anything that carries a permission set (an AuthContext, a principal, a test double). */
export interface HasPermissions {
  readonly permissions: ReadonlySet<PermissionKey>;
}

/**
 * A legacy profile bounds the reachable warehouses/clients. A narrower Core role
 * can only reduce that range. Discard grants missing either dimension, then
 * check every combination in this rectangle per permission before using it.
 */
function intersectScope(profile: Scope, assignments: readonly RoleAssignment[]): Scope {
  const warehouses = new Set<string>();
  const clients = new Set<string>();
  let everyClient = false;
  for (const row of assignments) {
    if (row.app !== 'wms' || !row.permissions.length) continue;
    const w = row.scopes?.warehouse;
    const c = row.scopes?.client;
    if (!w || !c) continue;
    const matchingWarehouses = profile.warehouseIds.filter((id) => w === 'all' || w.includes(id));
    const matchingClients =
      c === 'all'
        ? profile.clientIds
        : c.filter((id) => id && (profile.clientIds === 'all' || profile.clientIds.includes(id)));
    if (!matchingWarehouses.length || (c !== 'all' && !matchingClients.length)) continue;
    for (const id of matchingWarehouses) warehouses.add(id);
    if (matchingClients === 'all') everyClient = true;
    else for (const id of matchingClients) clients.add(id);
  }
  return { warehouseIds: [...warehouses], clientIds: everyClient ? 'all' : [...clients] };
}

export async function loadPermissions(
  db: AppDb,
  user: Pick<SessionUser, 'id' | 'role'> & Partial<Pick<SessionUser, 'orgId' | 'allClients'>>,
  requested?: Scope | { readonly warehouseId: string },
): Promise<PermissionGrant> {
  if (usesCoreRoles('wms')) {
    if (!user.orgId || user.allClients === undefined) {
      return { permissions: new Set<string>(), restrictions: [], roleKeys: [], assignments: [] };
    }
    const scope =
      requested && 'warehouseIds' in requested
        ? requested
        : await getScope(db, { id: user.id, role: user.role, allClients: user.allClients });
    let warehouse = scope.warehouseIds;
    if (requested && 'warehouseId' in requested) {
      if (!warehouse.includes(requested.warehouseId))
        return { permissions: new Set<string>(), restrictions: [], roleKeys: [], assignments: [] };
      warehouse = [requested.warehouseId];
    }
    const rows = await resolveAppAssignments(db, { orgId: user.orgId, userId: user.id, app: 'wms' }, []);
    return warehouseGrant({ warehouseIds: warehouse, clientIds: scope.clientIds }, rows);
  }
  const assigned = await db
    .select({ id: roles.id, key: roles.key, restrictions: roles.restrictions })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));

  const restrictions = [...new Set(assigned.flatMap((r) => r.restrictions ?? []))];
  const roleKeys = assigned.map((r) => r.key);

  // Each read happens only when the rule looks at it: an admin needs neither, a person with roles
  // needs their permissions, a person with none needs to have a profile (C1: resolveSession already
  // rejects those without one; this is defence in depth).
  const admin = isWmsAdminRole(user.role);
  const hasProfile =
    admin || assigned.length > 0
      ? true
      : (
          await db
            .select({ userId: userProfiles.userId })
            .from(userProfiles)
            .where(eq(userProfiles.userId, user.id))
            .limit(1)
        ).length > 0;
  const granted =
    admin || assigned.length === 0
      ? []
      : (
          await db
            .select({ permission: rolePermissions.permission })
            .from(rolePermissions)
            .where(
              inArray(
                rolePermissions.roleId,
                assigned.map((r) => r.id),
              ),
            )
        ).map((r) => r.permission);
  const inputs = { legacyRole: user.role, hasProfile, roleCount: assigned.length, granted, restrictions };
  const permissions = wmsEffectivePermissions(inputs);
  return { permissions, restrictions, roleKeys, assignments: wmsAssignments(inputs) };
}

/** The legacy profile limits reach. Only current Core assignments confer a role
 * on the request, including for callers with a stale legacy admin profile. */
export function sessionForGrant(user: SessionUser, grant: PermissionGrant): SessionUser {
  if (!usesCoreRoles('wms')) return user;
  const role = LEGACY_USER_ROLES.find((key) => grant.roleKeys.includes(key)) ?? 'viewer';
  return { ...user, role };
}

export function can(subject: HasPermissions, key: PermissionKey): boolean {
  return subject.permissions.has(key);
}

export function canAny(subject: HasPermissions, keys: readonly PermissionKey[]): boolean {
  return keys.some((k) => subject.permissions.has(k));
}

/**
 * The server check (T-08): a signed-in person's role assignments go through `authorize()` in
 * @kitstak/permissions, deny by default. Layer 1 is the plan gate each request runs first, so it is passed as
 * gated. A subject built in code with no assignments (a system actor) is read from its permission set.
 */
export function allows(
  subject: HasPermissions & {
    readonly assignments?: readonly RoleAssignment[];
    readonly user?: Pick<SessionUser, 'id' | 'orgId'>;
  },
  keys: readonly PermissionKey[],
): boolean {
  if (!subject.assignments) return !subject.user && canAny(subject, keys);
  if (!subject.user?.id || !subject.user.orgId) return false;
  const who = {
    kind: 'session',
    orgId: subject.user.orgId,
    userId: subject.user.id,
    assignments: subject.assignments,
  } as const;
  return keys.some((key) => {
    const id = WMS_NAMES[key];
    return Boolean(id && domainAccess('wms', who, id, { orgId: who.orgId }).allow);
  });
}

/** Throws FORBIDDEN unless the subject holds `key` (or any of `key[]`). */
export function requirePermission(
  subject: HasPermissions & {
    readonly assignments?: readonly RoleAssignment[];
    readonly user?: Pick<SessionUser, 'id' | 'orgId'>;
  },
  key: PermissionKey | readonly PermissionKey[],
): void {
  const keys = typeof key === 'string' ? [key] : key;
  if (!allows(subject, keys)) throw forbiddenError();
}

export const FORBIDDEN_PATH = '/forbidden';

export interface PageAuth extends PermissionGrant {
  readonly user: SessionUser;
}

/** Match the same selected permission range as buildAuthContext on page entry. */
async function loadPagePermissions(db: AppDb, user: SessionUser): Promise<PermissionGrant> {
  if (!usesCoreRoles('wms')) return loadPermissions(db, user);
  const [scope, store] = await Promise.all([getScope(db, user), cookies()]);
  return loadPermissions(
    db,
    user,
    narrowScope(scope, store.get(CONTEXT_WAREHOUSE_COOKIE)?.value, store.get(CONTEXT_CLIENT_COOKIE)?.value),
  );
}

/**
 * For server components: ensures a session (else redirect to /login) and the permission
 * (else redirect to the shared 403 page `/forbidden`, owned by F4). Returns the grant.
 */
export async function requirePagePermission(
  key: PermissionKey | readonly PermissionKey[],
  from?: string,
): Promise<PageAuth> {
  const user = await getSessionUser();
  if (!user) redirect(from ? `/login?next=${encodeURIComponent(from)}` : '/login');
  const db = await getAppDb();
  const grant = await loadPagePermissions(db, user);
  const keys = typeof key === 'string' ? [key] : key;
  if (!allows({ ...grant, user }, keys))
    redirect(from ? `${FORBIDDEN_PATH}?from=${encodeURIComponent(from)}` : FORBIDDEN_PATH);
  return { user: sessionForGrant(user, grant), ...grant };
}

/* ------------------------------ Data restrictions ------------------------------ */

/** Default field names hidden per restriction (serializers may pass their own map). */
export const RESTRICTED_FIELDS: Readonly<Record<Restriction, readonly string[]>> = {
  carrier_cost: [
    'shippingCost',
    'carrierCost',
    'carrierFee',
    'rate',
    'totalShippingCostCents',
    'returnShippingCostCents',
    'rateCents',
    'totalShippingCost',
    'returnShippingCost',
    'total_shipping_cost',
    'return_shipping_cost',
    'total_shipping_cost_cents',
    'return_shipping_cost_cents',
    'rate_cents',
    'rateAmount',
    'totalCharge',
    'labelCost',
    'insuranceCost',
  ],
  carrier_account_data: [
    'accountNumber',
    'carrierAccountNumber',
    'billingAccount',
    'billingZip',
    'meterNumber',
  ],
  rate_shopping_data: [
    'rateShoppingResult',
    'rateQuotes',
    'rateShopRuleId',
    'selectedRate',
    'rateShoppingLog',
  ],
};

/**
 * Returns a copy of `row` with every field covered by the subject's restrictions set to null.
 * Never mutates the input.
 */
export function redactFor<T extends Record<string, unknown>>(
  subject: { readonly restrictions: readonly Restriction[] },
  row: T,
  fields: Partial<Readonly<Record<Restriction, readonly string[]>>> = RESTRICTED_FIELDS,
): T {
  if (subject.restrictions.length === 0) return row;
  const hidden = new Set(subject.restrictions.flatMap((r) => fields[r] ?? []));
  const entries = Object.entries(row).map(([k, v]) => [k, hidden.has(k) ? null : v] as const);
  return Object.fromEntries(entries) as T;
}

/** Resolve previously verified assignments for the current warehouse scope. */
export function warehouseGrant(scope: Scope, rows: readonly RoleAssignment[]): PermissionGrant {
  // Each permission must cover every place the warehouse query can return.
  const permissionScope = intersectScope(scope, rows);
  const assignments = coveringAssignments(rows, {
    warehouse: permissionScope.warehouseIds,
    client: permissionScope.clientIds,
  });
  const held = effectivePermissions({ assignments }, 'wms');
  const denies = fieldDenies({ assignments }, 'wms');
  return {
    assignments,
    permissionScope,
    permissions: new Set(PERMISSION_KEYS.filter((key) => held.has(WMS_NAMES[key] ?? ''))),
    restrictions: ROLE_RESTRICTIONS.filter((key) => denies.includes('wms.' + key)),
    roleKeys: assignments
      // Only an explicitly unbounded template carries the global admin label.
      // Scoped admins retain all actions covered by the selected range.
      .filter((a) => a.permissions.length && (a.role !== WMS_ADMIN_TEMPLATE || isGlobalWmsAdmin(a)))
      .map((a) => a.role.replace(/^wms\./, '')),
  };
}

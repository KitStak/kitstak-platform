/**
 * The ONE WMS access rule, shared by the WMS (session-store.ts `loadWarehouseAccess`,
 * permissions.ts `loadPermissions`, scope.ts `getScope`, tenancy/registry.ts `setupCandidates`) and
 * the Portal (the launcher's WMS tile and Portal search). Each app reads the rows with its own
 * handle; the decision is made here, so the two never disagree on who opens the WMS or what they
 * may see in it.
 *
 *   - Who works in a warehouse: a `user_profiles` row in it and no switched off `users` row.
 *   - What they may do there: legacy role `admin`, every permission; roles assigned, the union of
 *     their `role_permissions` (plus the self service pages); no roles yet, the default set of their
 *     legacy role; no profile, nothing.
 *   - Which warehouses they see: `admin`, all; warehouse links, those; no links, none (F-114).
 *     There is no fallback to every warehouse: the seeds link every user, the starter seed links
 *     the owner, and the user wizard, API and imports all require at least one warehouse.
 *   - Who may set up an organization's first warehouse: an org owner or admin of an organization
 *     whose plan holds the WMS, is not view only, and has no warehouse yet.
 *
 * Pure: no database, no server imports.
 */
import { NAMES as WMS_NAMES, TEMPLATES as WMS_TEMPLATES } from '@kitstak/permissions/apps/wms';
import { assignmentOf, effectivePermissions, isSuspendedMembership } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import {
  DEFAULT_ROLE_KEYS,
  PERMISSION_KEYS,
  SELF_SERVICE_PERMISSIONS,
  isPermissionKey,
  type DefaultRoleKey,
} from './wms-permission-catalog';

/** The legacy profile role that holds every permission and every warehouse. */
export const WMS_ADMIN_ROLE = 'admin';
/** The Core template ID, distinct from the short legacy profile role. */
export const WMS_ADMIN_TEMPLATE = 'wms.admin';

/** A warehouse or client selection cannot turn a scoped grant into global
 * administrator authority, even when it covers the entire selected range. */
export function isGlobalWmsAdmin(assignment: RoleAssignment): boolean {
  return (
    assignment.app === 'wms' &&
    assignment.role === WMS_ADMIN_TEMPLATE &&
    assignment.permissions.length > 0 &&
    assignment.scopes?.warehouse === 'all' &&
    assignment.scopes.client === 'all' &&
    Object.values(assignment.scopes).every((scope) => scope === 'all')
  );
}

export const isWmsAdminRole = (legacyRole: string): boolean => legacyRole === WMS_ADMIN_ROLE;

/* ------------------------------ Who works in a warehouse ------------------------------ */

export type WmsWarehouseAccess<P> =
  | { readonly ok: true; readonly profile: P }
  | { readonly ok: false; readonly reason: 'user_inactive' | 'no_profile' };

/**
 * Whether a person may work in one warehouse, from their `user_profiles` row and their legacy
 * `users` row there (either may be missing). A switched off `users` row refuses first. No profile
 * is an explicit deny (auth review 2026-11-11, C1): never viewer defaults.
 */
export function wmsWarehouseAccess<P>(
  profile: P | null | undefined,
  user: { readonly isActive: boolean } | null | undefined,
): WmsWarehouseAccess<P> {
  if (user && !user.isActive) return { ok: false, reason: 'user_inactive' };
  if (!profile) return { ok: false, reason: 'no_profile' };
  return { ok: true, profile };
}

/* ------------------------------ What they may do there ------------------------------ */

export interface WmsPermissionInputs {
  /** `user_profiles.legacy_role`. */
  readonly legacyRole: string;
  /** Whether a `user_profiles` row exists. Only read when no roles are assigned. */
  readonly hasProfile: boolean;
  /** How many roles are assigned (`user_roles` joined to `roles`). */
  readonly roleCount: number;
  /** The `role_permissions` keys of those roles. Unknown keys are dropped. */
  readonly granted: readonly (string | null)[];
}

const isDefaultRoleKey = (value: string): value is DefaultRoleKey =>
  (DEFAULT_ROLE_KEYS as readonly string[]).includes(value);

/** A person's effective WMS permissions in one warehouse. */
export function wmsEffectivePermissions(input: WmsPermissionInputs): ReadonlySet<string> {
  const held = effectivePermissions({ assignments: wmsAssignments(input) }, 'wms');
  return new Set(PERMISSION_KEYS.filter((key) => held.has(WMS_NAMES[key] ?? '')));
}

const wmsTemplate = (id: string): RoleAssignment => {
  const template = WMS_TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error('Unknown WMS template ' + id);
  return assignmentOf(template);
};

const toIds = (keys: readonly (string | null)[]): string[] =>
  keys.flatMap((key) => (key && isPermissionKey(key) && WMS_NAMES[key] ? [WMS_NAMES[key]] : []));

/**
 * A person's WMS roles as central role assignments (T-08, `@kitstak/permissions`): legacy `admin` is the
 * `wms.admin` template; no roles yet, the template of their legacy role (pre-seed fallback, real WMS identities
 * only, C1); roles assigned, one custom assignment with the union of their keys and their restrictions as field
 * denies (PR-7), plus the self service pages. Unknown keys are dropped.
 */
export function wmsAssignments(
  input: WmsPermissionInputs & { readonly restrictions?: readonly string[] },
): readonly RoleAssignment[] {
  if (isWmsAdminRole(input.legacyRole)) return [wmsTemplate(WMS_ADMIN_TEMPLATE)];
  if (input.roleCount === 0) {
    if (!input.hasProfile || !isDefaultRoleKey(input.legacyRole)) return [];
    return [wmsTemplate('wms.' + input.legacyRole)];
  }
  const denies = (input.restrictions ?? []).map((restriction) => 'wms.' + restriction);
  return [
    { app: 'wms', role: 'custom', permissions: toIds(input.granted), ...(denies.length ? { denies } : {}) },
    { app: 'wms', role: 'self_service', permissions: toIds(SELF_SERVICE_PERMISSIONS) },
  ];
}

/* ------------------------------ Which warehouses they see ------------------------------ */

/** `all`: every warehouse; `linked`: their `user_warehouses` rows; `none`: no warehouse. */
export type WmsWarehouseReach = 'all' | 'linked' | 'none';

export function wmsWarehouseReach(input: {
  readonly legacyRole: string;
  /** How many `user_warehouses` rows they have. Not read for an admin. */
  readonly linkedCount: number;
}): WmsWarehouseReach {
  if (isWmsAdminRole(input.legacyRole)) return 'all';
  // F-114 (AF-26): a non-admin with no warehouse links sees no warehouse, profile or not.
  return input.linkedCount > 0 ? 'linked' : 'none';
}

/* ------------------------------ Who may set up the first warehouse ------------------------------ */

/** Org roles allowed to set up an organization's warehouse. */
export const WMS_SETUP_ROLES: ReadonlySet<string> = new Set(['owner', 'admin']);

/** True when a `core.member.role` string ('owner', 'warehouse,billing') holds a setup role. */
export const isWmsSetupRole = (memberRole: string): boolean =>
  !isSuspendedMembership(memberRole) &&
  memberRole.split(',').some((role) => WMS_SETUP_ROLES.has(role.trim()));

export interface WmsSetupCandidate {
  /** The person's `core.member.role` string. */
  readonly memberRole: string;
  /** The WMS is in the organization's plan (full access or view only). */
  readonly entitled: boolean;
  /** The plan is view only right now. */
  readonly viewOnly?: boolean;
  /** The organization's active warehouse schema, null when it has none yet. */
  readonly schemaName: string | null;
}

/**
 * Whether this person may set up the organization's warehouse. Setting one up is a change, so a
 * view only plan offers no setup.
 */
export const maySetUpWmsWarehouse = (org: WmsSetupCandidate): boolean =>
  org.entitled && !org.viewOnly && org.schemaName === null && isWmsSetupRole(org.memberRole);

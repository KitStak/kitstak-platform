/**
 * Application RBAC: organization role → permission matrix.
 *
 * Roles mirror the Better Auth organization member roles. Permissions are
 * `resource:action` strings checked by `withApi({ permission })`. Board-level privacy
 * (private / shareable boards, board owners) is enforced additionally in services.
 *
 * What each role holds comes from KitStak's central role templates (T-08, `@kitstak/permissions`): the
 * `crm.<role>` template for CRM's own permissions and the `core.<role>` template for the organization ones.
 *
 * Pure module: safe to import from client code (e.g. to hide UI affordances), but the
 * server check in `withApi` (through `authorize()`) is the only authoritative one.
 */

import { TEMPLATES as CORE_TEMPLATES } from '@kitstak/permissions/apps/core';
import {
  MANY_NAMES as CRM_MANY_NAMES,
  NAMES as CRM_NAMES,
  TEMPLATES as CRM_TEMPLATES,
} from '@kitstak/permissions/apps/crm';
import { holds, isSuspendedMembership } from '@kitstak/permissions/effective';
import type { RoleAssignment, RoleTemplate } from '@kitstak/permissions/types';

export const ORG_ROLES = ['owner', 'admin', 'member', 'viewer', 'guest'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const PERMISSIONS = [
  // Organization
  'org:read',
  'org:update',
  'org:delete',
  'org:billing',
  // Members, teams, invitations
  'member:read',
  'member:invite',
  'member:update',
  'member:remove',
  'team:read',
  'team:write',
  // Workspaces & folders
  'workspace:read',
  'workspace:write',
  'workspace:delete',
  // Boards (structure: columns, groups, views, settings)
  'board:read',
  'board:create',
  'board:write',
  'board:delete',
  'board:share',
  // Items & cell values
  'item:read',
  'item:write',
  'item:delete',
  // Updates (comments) & files
  'update:read',
  'update:write',
  'update:moderate',
  'file:read',
  'file:write',
  // Dashboards
  'dashboard:read',
  'dashboard:write',
  // Automations
  'automation:read',
  'automation:write',
  // Import / export
  'data:import',
  'data:export',
  // Admin & security
  'audit:read',
  'api_token:manage',
  'webhook:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * The registry ids a CRM permission stands for (T-08, `@kitstak/permissions`). Usually one; `team:write` stands
 * for three Core ones and is held only when all three are.
 */
export function permissionIds(permission: Permission): readonly string[] {
  const many = CRM_MANY_NAMES[permission];
  if (many) return many;
  const id = CRM_NAMES[permission];
  if (!id) throw new Error('No registry permission for CRM ' + permission);
  return [id];
}

/** The central templates an org role holds in CRM: its CRM role and its organization role (PR-5). */
export function roleTemplates(role: OrgRole): readonly RoleTemplate[] {
  return [...CRM_TEMPLATES, ...CORE_TEMPLATES].filter(
    (t) => t.id === 'crm.' + role || t.id === 'core.' + role,
  );
}

function permissionsOfRole(role: OrgRole): ReadonlySet<Permission> {
  const held = new Set(roleTemplates(role).flatMap((t) => t.permissions));
  return new Set(PERMISSIONS.filter((permission) => permissionIds(permission).every((id) => held.has(id))));
}

/** What each org role may do in CRM, read from the central role templates (T-08). */
export const ROLE_PERMISSIONS: Readonly<Record<OrgRole, ReadonlySet<Permission>>> = Object.freeze(
  Object.fromEntries(ORG_ROLES.map((role) => [role, permissionsOfRole(role)])) as Record<
    OrgRole,
    ReadonlySet<Permission>
  >,
);

export function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === 'string' && (ORG_ROLES as readonly string[]).includes(value);
}

/**
 * Better Auth stores multiple roles as a comma-separated string. Returns the known roles,
 * ignoring unknown values (fail closed).
 */
export function parseRoles(raw: string | null | undefined): OrgRole[] {
  if (!raw || isSuspendedMembership(raw)) return [];
  return raw
    .split(',')
    .map((role) => role.trim())
    .filter(isOrgRole);
}

export function hasPermission(roles: OrgRole | readonly OrgRole[], permission: Permission): boolean {
  const list: readonly OrgRole[] = typeof roles === 'string' ? [roles] : roles;
  return list.some((role) => ROLE_PERMISSIONS[role].has(permission));
}

export function permissionsFor(roles: readonly OrgRole[]): Permission[] {
  const granted = new Set<Permission>();
  for (const role of roles) for (const permission of ROLE_PERMISSIONS[role]) granted.add(permission);
  return PERMISSIONS.filter((permission) => granted.has(permission));
}

const ROLE_RANK: Readonly<Record<OrgRole, number>> = { owner: 4, admin: 3, member: 2, viewer: 1, guest: 0 };

/** Highest-privilege role among the given roles (for display and comparisons). */
export function primaryRole(roles: readonly OrgRole[]): OrgRole | undefined {
  return [...roles].sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0];
}

/** True when `actor` may assign/modify a member holding `target` (cannot act on equal or higher, except owners). */
export function canManageRole(actor: OrgRole, target: OrgRole): boolean {
  if (actor === 'owner') return true;
  return ROLE_RANK[actor] > ROLE_RANK[target];
}

/** Preserve the effective grant set and any narrower API token limit at every service check. */
export interface PermissionContext {
  readonly roles: readonly OrgRole[];
  readonly assignments?: readonly RoleAssignment[];
  readonly permissions?: readonly Permission[];
}

export function contextHasPermission(ctx: PermissionContext, permission: Permission): boolean {
  if (ctx.permissions && !ctx.permissions.includes(permission)) return false;
  const assignments = ctx.assignments;
  return assignments
    ? permissionIds(permission).every((id) => holds({ assignments }, id))
    : hasPermission(ctx.roles, permission);
}

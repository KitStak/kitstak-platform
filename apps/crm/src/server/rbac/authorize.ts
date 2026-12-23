/**
 * CRM's server check through the central `authorize()` (T-08, @kitstak/permissions), deny by default. Each org
 * role a member holds grants its `crm.<role>` and `core.<role>` templates; several roles combine as a union (PR-3).
 * Layer 1 is the plan gate `withApi` runs first, so it is passed as gated. Board privacy stays in the services.
 */
import 'server-only';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { domainAccess } from '@kitstak/capabilities';
import { assignmentOf } from '@kitstak/permissions/effective';
import { permissionIds, roleTemplates, type OrgRole, type Permission } from './permissions';

export function crmAllows(
  reader: { readonly orgId: string; readonly userId: string },
  roles: readonly OrgRole[],
  permission: Permission,
  resolved?: readonly RoleAssignment[],
): boolean {
  const assignments = resolved ?? roles.flatMap((role) => roleTemplates(role).map((t) => assignmentOf(t)));
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments } as const;
  return permissionIds(permission).every((id) => domainAccess('crm', who, id, { orgId: reader.orgId }).allow);
}

/** What only an organization owner or admin reaches in the CRM (naming billing managers: the owner alone). */
export type AdminRight =
  | 'crm.boards.read_all'
  | 'crm.trash.purge'
  | 'crm.api_tokens.read_all'
  | 'crm.updates.moderate'
  | 'crm.audit.read'
  | 'core.org.update'
  | 'core.teams.update'
  | 'core.billing.start_trial'
  | 'core.billing.assign_managers';

/**
 * Asks the central check for an admin right, with the CRM roles the person holds. The grants of a custom role are
 * left out on purpose: only a real CRM role opens private boards and closed workspaces (`auth/session.ts`).
 */
export function adminMay(
  ctx: { readonly orgId: string; readonly userId: string | null; readonly roles: readonly OrgRole[] },
  right: AdminRight,
): boolean {
  const assignments = ctx.roles.flatMap((role) => roleTemplates(role).map((t) => assignmentOf(t)));
  const who = { kind: 'session', orgId: ctx.orgId, userId: ctx.userId ?? '', assignments } as const;
  return domainAccess('crm', who, right, { orgId: ctx.orgId }).allow;
}

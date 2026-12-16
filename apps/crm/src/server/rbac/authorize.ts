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

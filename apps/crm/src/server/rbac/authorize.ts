/**
 * CRM's server check through the central `authorize()` (T-08, @kitstak/permissions), deny by default. Each org
 * role a member holds grants its `crm.<role>` and `core.<role>` templates; several roles combine as a union (PR-3).
 * Layer 1 is the plan gate `withApi` runs first, so it is passed as gated. Board privacy stays in the services.
 */
import 'server-only';
import { authorize } from '@kitstak/permissions';
import { assignmentOf } from '@kitstak/permissions/effective';
import { permissionIds, roleTemplates, type OrgRole, type Permission } from './permissions';

export function crmAllows(
  reader: { readonly orgId: string; readonly userId: string },
  roles: readonly OrgRole[],
  permission: Permission,
): boolean {
  const assignments = roles.flatMap((role) => roleTemplates(role).map((t) => assignmentOf(t)));
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments } as const;
  return permissionIds(permission).every(
    (id) => authorize(who, id, { orgId: reader.orgId }, { entitlements: 'gated' }).allow,
  );
}

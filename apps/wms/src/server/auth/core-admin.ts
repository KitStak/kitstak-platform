import { WMS_ADMIN_TEMPLATE } from '@kitstak/db/wms-access';
import type { RoleAssignment } from '@kitstak/permissions/types';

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

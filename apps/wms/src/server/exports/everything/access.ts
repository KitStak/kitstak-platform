/**
 * Who may export everything (T-26): a warehouse admin who sees all of the org's data.
 *
 * The route asks for `settings.company_settings.update` first. That alone is not enough here:
 * the archive is not filtered by warehouse or client and is not masked by role restrictions, so
 * the person must also hold the admin role, reach every warehouse and every client, and have no
 * data restriction (carrier cost, carrier account data, rate shopping data).
 *
 * The rule is about what the person is granted, not what they have selected. The header working
 * context (the `ks_ctx_wh` and `ks_ctx_client` cookies) narrows the request's grant when roles
 * come from Core, so the grant is read again here with no selection. The selection is never
 * read: it can neither refuse a full access admin nor let anyone else in.
 */
import { usesCoreRoles } from '@kitstak/db/member-roles';
import { isWmsAdminRole } from '@kitstak/db/wms-access';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { allows, loadPermissions, sessionForGrant } from '@/server/auth/permissions';
import { warehouses } from '@/server/db/schema';

export const EXPORT_EVERYTHING_PERMISSION = 'settings.company_settings.update';

type Granted = Pick<AuthContext, 'user' | 'permissions' | 'assignments' | 'restrictions' | 'scope'>;

/** The person's grant with no working context selected, or null when it cannot be told. */
async function grantedAccess(db: AppDb, auth: AuthContext): Promise<Granted | null> {
  // Without Core roles the selection only narrows `viewScope`: the grant is already whole.
  if (!usesCoreRoles('wms')) return auth;
  if (!auth.profileScope) return null;
  const grant = await loadPermissions(db, auth.user, auth.profileScope);
  return {
    ...grant,
    user: sessionForGrant(auth.user, grant),
    scope: grant.permissionScope ?? auth.profileScope,
  };
}

export async function mayExportEverything(db: AppDb, auth: AuthContext): Promise<boolean> {
  const granted = await grantedAccess(db, auth);
  if (!granted) return false;
  if (!allows(granted, [EXPORT_EVERYTHING_PERMISSION])) return false;
  if (!isWmsAdminRole(granted.user.role)) return false;
  if (granted.restrictions.length > 0) return false;
  if (granted.scope.clientIds !== 'all') return false;
  const reach = new Set(granted.scope.warehouseIds);
  const all = await db.select({ id: warehouses.id }).from(warehouses);
  return all.every((w) => reach.has(w.id));
}

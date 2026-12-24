/**
 * Whose imports a person sees (F-229). An import batch names no client, and its rows can belong to any
 * client of the org, so a person limited to some clients sees only the imports they uploaded.
 *
 * Warehouses do not narrow it: every person who is not an admin is linked to named warehouses, so that
 * limit is the normal case for staff who share one import history.
 *
 * The rule is about what the person is granted, not what they have selected: the client picked in the
 * header narrows the request's grant when roles come from Core, so the grant is read again without it.
 */
import { usesCoreRoles } from '@kitstak/db/member-roles';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { can, loadPermissions, type PermissionGrant } from '@/server/auth/permissions';
import type { SessionUser } from '@/server/auth/session-store';

/** The uploader to filter by, or null for every import. */
export type ImportUploader = string | null;

/** For a grant that was read with no client selected. */
export function importUploaderOf(
  user: Pick<SessionUser, 'id' | 'allClients'>,
  grant: Pick<PermissionGrant, 'permissionScope'>,
): ImportUploader {
  const everyClient = user.allClients && (grant.permissionScope?.clientIds ?? 'all') === 'all';
  return everyClient ? null : user.id;
}

/** For a request, whose grant may be narrowed to the selected client. `permission` is the import's own. */
export async function importUploaderFor(
  db: AppDb,
  auth: AuthContext,
  permission: string,
): Promise<ImportUploader> {
  const grant = usesCoreRoles('wms') ? await loadPermissions(db, auth.user, auth.profileScope) : auth;
  return can(grant, permission) ? importUploaderOf(auth.user, grant) : auth.user.id;
}

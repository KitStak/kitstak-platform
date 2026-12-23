// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the WMS rows of the role contract, through the
// central check `allows` that every route and page gate asks, with the assignments `loadPermissions`
// builds from a person's profile and role rows (`wmsAssignments`). The rows are in
// `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { wmsAssignments, wmsEffectivePermissions, type WmsPermissionInputs } from '@kitstak/db/wms-access';
import { PERMISSION_KEYS } from '@kitstak/db/wms-permission-catalog';
import { NAMES } from '@kitstak/permissions/apps/wms';
import { allows } from '@/server/auth/permissions';
import { CLIENT_ROLE_KEY, CLIENT_ROLE_PERMISSIONS } from '@/server/db/seed/access';

const user = { id: 'user', orgId: 'org' };

/** Registry id to the permission keys the WMS asks by. */
const keysOf = new Map<string, string[]>();
for (const key of PERMISSION_KEYS) {
  const id = NAMES[key];
  if (id) keysOf.set(id, [...(keysOf.get(id) ?? []), key]);
}

/** What `loadPermissions` reads about the person: the profile role, and the role rows when there are any. */
function inputsOf(row: RoleRow): WmsPermissionInputs {
  const role = row.subject.appRole;
  if (!role) return { legacyRole: 'viewer', hasProfile: false, roleCount: 0, granted: [] };
  // The seeded Client role: a viewer profile with one role row holding the client keys.
  if (role === CLIENT_ROLE_KEY)
    return { legacyRole: 'viewer', hasProfile: true, roleCount: 1, granted: CLIENT_ROLE_PERMISSIONS };
  return { legacyRole: role, hasProfile: true, roleCount: 0, granted: [] };
}

function check(row: RoleRow) {
  const inputs = inputsOf(row);
  const subject = { user, permissions: wmsEffectivePermissions(inputs), assignments: wmsAssignments(inputs) };
  return (permission: string) => allows(subject, keysOf.get(permission) ?? []);
}

describeRoleContract(vitest, { app: 'wms', askable: [...keysOf.keys()], check });

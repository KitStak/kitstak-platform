/**
 * Grant limit (F-110, audit AF-07): a user can only give permissions they hold themselves.
 *
 * Enforced on every path that hands out access:
 *   - role create, edit and duplicate (`repositories/roles.ts`): the permissions the role gains;
 *   - Manage Restrictions (`setRestrictions`): lifting a restriction that applies to the actor;
 *   - assigning roles to a user (`createUser` / `updateUser`, which the user imports use too):
 *     every newly assigned role's permissions, and the person may not lose a restriction that
 *     applies to the actor (a user's restrictions are the union of their roles' restrictions).
 * A new role starts with the creator's restrictions, and a copy keeps the source's plus the
 * copier's, so neither can be used to hand out a role without them.
 * A user with every permission (the Admin role, the org owner) passes every check. Editing your
 * own role is covered by the same rule: the role can only gain permissions you already have.
 */
import { AppError } from '@/server/api/errors';
import { RESTRICTION_DEFS } from '@/lib/grid-defs/admin/roles';
import { getPermission, isPermissionKey } from './permission-catalog';
import type { HasPermissions, Restriction } from './permissions';

export const GRANT_LIMIT_MESSAGE = 'You can only give permissions you have yourself.';

const LISTED = 5;

const permissionLabel = (key: string): string => {
  const def = getPermission(key);
  return def ? `${def.pageLabel}: ${def.label}` : key;
};

function listOf(labels: readonly string[]): string {
  const shown = labels.slice(0, LISTED).join(' · ');
  return labels.length > LISTED ? `${shown} and ${labels.length - LISTED} more` : shown;
}

/** Catalog permissions in `keys` the subject does not hold (unknown keys grant nothing). */
export function permissionsNotHeld(subject: HasPermissions, keys: Iterable<string>): string[] {
  const missing = new Set<string>();
  for (const key of keys) if (isPermissionKey(key) && !subject.permissions.has(key)) missing.add(key);
  return [...missing];
}

/**
 * Throws FORBIDDEN when `keys` include a permission the subject lacks. `source` names what
 * carries them (e.g. a role being assigned); `field` puts the message on that form field too.
 */
export function assertCanGrant(
  subject: HasPermissions,
  keys: Iterable<string>,
  options: { readonly source?: string; readonly field?: string } = {},
): void {
  const missing = permissionsNotHeld(subject, keys);
  if (missing.length === 0) return;
  const list = listOf(missing.map(permissionLabel));
  const message = options.source
    ? `${GRANT_LIMIT_MESSAGE} ${options.source} has permissions you don't have: ${list}.`
    : `${GRANT_LIMIT_MESSAGE} You don't have: ${list}.`;
  throw new AppError('FORBIDDEN', message, {
    details: { missingPermissions: missing },
    ...(options.field ? { fieldErrors: { [options.field]: [message] } } : {}),
  });
}

/**
 * Throws FORBIDDEN when a restriction that applies to the subject would be lifted. `field` puts
 * the message on that form field too.
 */
export function assertCanLiftRestrictions(
  subject: { readonly restrictions: readonly Restriction[] },
  lifted: Iterable<Restriction>,
  options: { readonly field?: string } = {},
): void {
  const own = [...new Set(lifted)].filter((key) => subject.restrictions.includes(key));
  if (own.length === 0) return;
  const labels = own.map((key) => RESTRICTION_DEFS.find((d) => d.key === key)?.label ?? key);
  const message = `You can't remove a restriction that applies to you: ${listOf(labels)}.`;
  throw new AppError('FORBIDDEN', message, {
    details: { restrictions: own },
    ...(options.field ? { fieldErrors: { [options.field]: [message] } } : {}),
  });
}

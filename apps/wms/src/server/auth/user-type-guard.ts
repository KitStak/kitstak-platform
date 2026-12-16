/**
 * Who may change a user's type (F-121). The `Owner` user type is the account owner of the
 * warehouse: the user screens never offer it, and other apps read it as the top role (Pulse makes
 * a warehouse owner a Pulse admin). Holding `settings.users.edit` is not enough to hand it out.
 *
 *   - Nobody changes their own user type.
 *   - Only the account owner may make someone an owner, or change the type of someone who is one.
 *     The account owner is a user whose type is `Owner` here, or an owner of the organization that
 *     owns this warehouse (`core.member`). A warehouse made in the Portal starts with no `Owner`
 *     user, so the organization owner is the one who may name one.
 *
 * Enforced in `createUser` and `updateUser` (`repositories/users.ts`), which the Add user wizard,
 * the Edit user drawer and the user imports all go through. Server side: the screens are not trusted.
 */
import { isSuspendedMember } from '@/server/auth/member-status';
import { and, eq } from 'drizzle-orm';
import { member } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { users } from '@/server/db/schema';
import type { AuthContext } from './context';
import { warehouseOrgId } from './credentials';

export const OWNER_USER_TYPE = 'Owner';

export const OWN_USER_TYPE_MESSAGE = "You can't change your own user type.";
export const OWNER_USER_TYPE_MESSAGE =
  'Only the account owner can make someone an owner or change the user type of an owner.';

function refuse(message: string): AppError {
  return new AppError('FORBIDDEN', message, { fieldErrors: { userType: [message] } });
}

/** True for a `core.member.role` list that holds `owner` (a deactivated member holds nothing). */
export function orgRoleHoldsOwner(raw: string | null | undefined): boolean {
  if (!raw || isSuspendedMember(raw)) return false;
  return raw.split(',').some((part) => part.trim().toLowerCase() === 'owner');
}

/**
 * Whether the signed in user is the account owner of this warehouse: an active `Owner` user here,
 * or an owner of the organization the warehouse belongs to. Read from the database on every call,
 * so a session that outlived a change of type does not count.
 */
export async function isAccountOwner(db: AppDb, auth: AuthContext): Promise<boolean> {
  const self = (
    await db
      .select({ userType: users.userType, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, auth.user.id))
      .limit(1)
  )[0];
  if (self?.isActive && self.userType === OWNER_USER_TYPE) return true;
  const orgId = await warehouseOrgId(db);
  const membership = (
    await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, auth.user.id)))
      .limit(1)
  )[0];
  return orgRoleHoldsOwner(membership?.role);
}

/**
 * Throws 403 unless the signed in user may give `targetId` the user type `next`. `previous` is
 * the person's type before the save, or null for a new person. An unchanged type passes untouched,
 * so an edit of name, roles or warehouses works as before.
 */
export async function assertMayChangeUserType(
  db: AppDb,
  auth: AuthContext,
  change: { readonly targetId: string | null; readonly previous: string | null; readonly next: string },
): Promise<void> {
  if (change.previous === change.next) return;
  if (change.targetId !== null && change.targetId === auth.user.id) throw refuse(OWN_USER_TYPE_MESSAGE);
  if (change.previous !== OWNER_USER_TYPE && change.next !== OWNER_USER_TYPE) return;
  if (await isAccountOwner(db, auth)) return;
  throw refuse(OWNER_USER_TYPE_MESSAGE);
}

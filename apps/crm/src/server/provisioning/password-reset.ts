/**
 * The work of `scripts/reset-account-password.ts`: sets a new password on an account that already
 * signs in with one. It never makes an account, never adds a password to a person who has none, and
 * never switches a blocked account back on.
 */
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { schema, type KitstakPgDatabase } from '@kitstak/db/client-pg';
import { REPOSITORY_SEED_PASSWORDS } from '@kitstak/db/seed-target';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { passwordProblems } from './owner-spec';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const RESET_USAGE = `Usage:
  reset-account-password --email <address>

The password is never passed as a flag: it is asked for twice without echo.`;

export type ResetArgs =
  { readonly ok: true; readonly email: string } | { readonly ok: false; readonly error: string };

export function parseResetArgs(argv: readonly string[]): ResetArgs {
  const [flag, value, ...rest] = argv;
  const email = (value ?? '').trim().toLowerCase();
  // The arguments are not repeated in the message: one of them could be a password typed by mistake.
  if (flag !== '--email' || rest.length > 0) return { ok: false, error: 'Pass --email and nothing else.' };
  if (!EMAIL.test(email)) return { ok: false, error: '--email must be a valid email address.' };
  return { ok: true, email };
}

export interface ResetTarget {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

/** The rules of sign up, and never a demo password that anyone can read in the repository. */
export function resetPasswordProblems(password: string, target: ResetTarget): readonly string[] {
  if (REPOSITORY_SEED_PASSWORDS.includes(password.normalize('NFKC')))
    return ['This is a demo password from the repository. Choose another one.'];
  return passwordProblems(password, target);
}

type Reader = Pick<KitstakPgDatabase, 'select'>;

/** The one account with this email that may get a new password. Throws a plain sentence otherwise. */
export async function findResetTarget(db: Reader, email: string): Promise<ResetTarget> {
  const { account, signInBlocks, user } = schema;
  const people = await db
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(user)
    .where(sql`lower(${user.email}) = ${email}`);
  const [person] = people;
  if (!person) throw new Error(`No account has the email ${email}.`);
  if (people.length > 1) throw new Error(`More than one account has the email ${email}.`);
  const blocks = await db
    .select({ userId: signInBlocks.userId })
    .from(signInBlocks)
    .where(eq(signInBlocks.userId, person.userId));
  if (blocks.length > 0) throw new Error('This account is switched off. A new password would not open it.');
  const credentials = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.userId, person.userId),
        eq(account.providerId, 'credential'),
        isNotNull(account.password),
      ),
    );
  if (credentials.length !== 1)
    throw new Error(`Expected one password on this account, found ${credentials.length}.`);
  return person;
}

/**
 * Writes the new hash, ends every session of the account and clears its lockout, in one transaction.
 * A forced password change lifts by itself, because it names the old hash
 * (`isPasswordChangeRequired`). Returns how many session rows were removed.
 */
export async function resetAccountPassword(
  db: KitstakPgDatabase,
  target: ResetTarget,
  credentialHash: string,
  now: Date = new Date(),
): Promise<{ readonly sessionsEnded: number }> {
  const { account, member, passwordPolicyState, session, userProfiles } = schema;
  return db.transaction(async (tx) => {
    // Checked again here: the account may have changed while the password was typed.
    const current = await findResetTarget(tx, target.email.toLowerCase());
    if (current.userId !== target.userId) throw new Error('The account changed. Run this again.');
    const updated = await tx
      .update(account)
      .set({ password: credentialHash, updatedAt: now })
      .where(and(eq(account.userId, target.userId), eq(account.providerId, 'credential')))
      .returning({ id: account.id });
    if (updated.length !== 1) throw new Error('The account changed. Run this again.');
    // The WMS counts the age of a password from its own rows: the profile, and the user row in the
    // warehouse of every organization the person belongs to.
    await tx
      .update(userProfiles)
      .set({ passwordChangedAt: now })
      .where(eq(userProfiles.userId, target.userId));
    const memberships = await tx
      .select({ orgId: member.organizationId })
      .from(member)
      .where(eq(member.userId, target.userId));
    for (const { orgId } of memberships) {
      const warehouse = await findWmsTenantSchema(tx, orgId);
      if (!warehouse) continue;
      await tx.execute(sql`
        UPDATE ${wmsTable(warehouse, 'users')}
        SET password_changed_at = ${now.toISOString()}, failed_login_count = 0, locked_until = NULL
        WHERE id = ${target.userId}`);
    }
    await tx.delete(passwordPolicyState).where(eq(passwordPolicyState.email, target.email.toLowerCase()));
    const ended = await tx
      .delete(session)
      .where(eq(session.userId, target.userId))
      .returning({ id: session.id });
    return { sessionsEnded: ended.length };
  });
}

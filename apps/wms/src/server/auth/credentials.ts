import { identityStatement } from './identity-store';
import { dbGet } from '@/server/db/sql';
import { restrictedWarehouse } from '@/server/db/restricted';
/**
 * Core identity + credential helpers (blueprint §1.4). Credentials no longer live in
 * `wms.users.password_hash`: the shared Better Auth tables are the source of truth —
 * `core."user"` (identity), `core.account` (`provider_id = 'credential'`, the password
 * hash), `core.member` (platform-org membership) and `wms.user_profiles` (WMS-only
 * identity columns). The WMS row id and the core user id are THE SAME uuid string, so
 * every `wms.*` FK keeps working and `SessionUser.id` is unchanged.
 *
 * New hashes are Better Auth scrypt; migrated/seeded bcrypt hashes verify through the
 * shared `passwordCompat` verifier (`$2a$/$2b$/$2y$` → bcryptjs).
 */
import { isSuspendedMember } from '@/server/auth/member-status';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { blockSignIn, isBcryptHash, unblockSignIn, type RawSqlExecutor } from '@kitstak/auth';
import { BILLING_ONLY_ROLE, WAREHOUSE_ONLY_ROLE } from '@kitstak/auth/access-control';
import {
  account,
  invitation,
  member,
  organization,
  passwordPolicyState,
  user,
  userProfiles,
} from '@kitstak/db/schema';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import bcrypt from 'bcryptjs';
import { WMS_PLATFORM_SCHEMA } from '@kitstak/db/wms-tenants';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { companySettings, users } from '@/server/db/schema';
import { currentWmsSchema } from '@/server/db/tenant';
import { orgIdForDb, registerPlatformTenant } from '@/server/tenancy/registry';

export const PLATFORM_ORG_SLUG = 'kitstak';
export const CREDENTIAL_PROVIDER = 'credential';

export type WmsLegacyRole = (typeof users.$inferSelect)['role'];

/** Org roles a WMS edit must never change: they are granted in the Portal or the CRM, not here. */
const PRESERVED_ORG_ROLES: ReadonlySet<string> = new Set(['owner', 'admin', 'member', 'viewer']);
/**
 * Org roles that use no seat of a paid plan (`CATALOG.freeRoles` in @kitstak/billing). A person who
 * holds only these keeps them when the WMS puts `warehouse` next to them.
 */
const FREE_ORG_ROLES: ReadonlySet<string> = new Set(['guest', BILLING_ONLY_ROLE, WAREHOUSE_ONLY_ROLE]);

/**
 * The `core.member.role` a WMS user gets in the warehouse's organization, given the role string
 * they hold there now (null: not a member yet). null back means "keep it as it is". PURE.
 *
 *  - A new person gets `warehouse` ("Warehouse only", pricing 2026-12): they sign in to the WMS and
 *    Crew and use no CRM or Projects seat. A WMS `admin` is a warehouse admin, NOT a platform
 *    organization admin (auth review 2026-11-11, H3): org `admin` would grant Better Auth's
 *    /api/auth/organization/* powers on every app. WMS powers live in the WMS roles, so the org
 *    role is the same for every WMS user. Only an owner or admin in the Portal grants more.
 *  - A person who holds `owner`, `admin`, `member` or `viewer` is never moved down: they keep the
 *    role and the seat they already have.
 *  - A person who holds only free roles (a guest, a person who only manages billing) gets
 *    `warehouse` in front of them: `warehouse,billing` still manages billing.
 *  - A suspended member stays suspended. Only an explicit membership change may restore them.
 */
export function orgRoleForWmsUser(current: string | null): string | null {
  if (current === null) return WAREHOUSE_ONLY_ROLE;
  if (isSuspendedMember(current)) return null;
  const held = current
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (held.some((part) => PRESERVED_ORG_ROLES.has(part))) return null;
  const kept = held.filter(
    (part, index) => FREE_ORG_ROLES.has(part) && part !== WAREHOUSE_ONLY_ROLE && held.indexOf(part) === index,
  );
  const next = [WAREHOUSE_ONLY_ROLE, ...kept].join(',');
  return next === held.join(',') ? null : next;
}

/**
 * The platform organization (slug `kitstak`) — owner of the original `wms` schema; created on
 * demand and registered in core.wms_tenants. Other orgs have their own warehouse schemas: use
 * `warehouseOrgId(db)` for "the org this handle's warehouse belongs to".
 */
export async function ensurePlatformOrg(db: AppDb, now: Date = new Date()): Promise<string> {
  const orgId = await findOrCreatePlatformOrg(db, now);
  await registerPlatformTenant(db, orgId);
  return orgId;
}

/**
 * The organization owning the warehouse `db` reads/writes: the platform org for `wms`, the
 * registered org for a tenant schema. Throws for an unregistered tenant schema.
 */
export async function warehouseOrgId(db: AppDb, now: Date = new Date()): Promise<string> {
  const schemaName = await currentWmsSchema(db);
  if (schemaName === WMS_PLATFORM_SCHEMA && !restrictedWarehouse()) return await ensurePlatformOrg(db, now);
  const orgId = await orgIdForDb(db);
  if (!orgId) throw new Error(`Warehouse schema ${schemaName} is not registered to an organization`);
  return orgId;
}

async function findOrCreatePlatformOrg(db: AppDb, now: Date): Promise<string> {
  const existing = (
    await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.slug, PLATFORM_ORG_SLUG))
      .limit(1)
  )[0];
  if (existing) return existing.id;
  const company = (
    await db.select({ displayName: companySettings.displayName }).from(companySettings).limit(1)
  )[0];
  const inserted = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name: company?.displayName ?? 'KitStak',
      slug: PLATFORM_ORG_SLUG,
      createdAt: now,
    })
    .onConflictDoNothing({ target: organization.slug })
    .returning({ id: organization.id });
  if (inserted[0]) return inserted[0].id;
  const raced = (
    await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.slug, PLATFORM_ORG_SLUG))
      .limit(1)
  )[0];
  if (!raced) throw new Error('Could not create the platform organization');
  return raced.id;
}

/**
 * True when the core identity belongs to NO organization other than the one owning this
 * warehouse. Only then may a WMS admin change its password, email or credential, delete it,
 * or end its sessions everywhere: core identities are shared platform-wide, and one org's
 * warehouse admin must never be able to take over or lock out a member of another org.
 */
export async function identityManagedHere(db: AppDb, userId: string): Promise<boolean> {
  if (restrictedWarehouse()) {
    // The warehouse login cannot inspect other tenants' memberships. A
    // missing answer must never give this warehouse control of a password.
    const row = await dbGet<{ shared: boolean }>(
      db,
      sql`SELECT core.wms_identity_shared(${userId}::uuid) AS shared`,
    );
    return row?.shared === false;
  }
  const orgId = await warehouseOrgId(db);
  const other = (
    await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), ne(member.organizationId, orgId)))
      .limit(1)
  )[0];
  return !other;
}

// A name edit must not refresh membership, credentials or sign-in status.
export async function renameManagedIdentity(db: AppDb, userId: string, name: string): Promise<void> {
  if (!(await identityManagedHere(db, userId))) return;
  await identityStatement(db, async (identity) =>
    identity.update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, userId)),
  );
}

/**
 * True when the owner of this account has proven the mailbox (`core."user".email_verified`): with
 * the emailed code in the Portal, or with the proof in an invite email. From then on the account
 * is theirs: no warehouse admin may set or reset its password (billing review round 5). Before
 * that, any password on it is removed at the first proof, with every session, by the Portal.
 */
export async function mailboxProven(db: AppDb, userId: string): Promise<boolean> {
  const row = (
    await identityStatement(db, async (identity) =>
      identity.select({ emailVerified: user.emailVerified }).from(user).where(eq(user.id, userId)).limit(1),
    )
  )[0];
  return row?.emailVerified === true;
}

/** The one sentence an administrator reads when the password is the person's own to change. */
export const PASSWORD_IS_THEIRS_MESSAGE =
  'This person confirmed their email, so only they can change their password. They can use "Forgot password" on the sign in page.';

/**
 * Throws INVALID_STATE unless a warehouse admin may set this account's password: the identity is
 * managed here (`identityManagedHere`) and its mailbox is not proven yet (`mailboxProven`).
 */
export async function assertAdminMaySetPassword(db: AppDb, userId: string, action: string): Promise<void> {
  await assertIdentityManagedHere(db, userId, action);
  if (await mailboxProven(db, userId)) throw new AppError('INVALID_STATE', PASSWORD_IS_THEIRS_MESSAGE);
}

/** Throws INVALID_STATE unless `identityManagedHere` (see there). */
export async function assertIdentityManagedHere(db: AppDb, userId: string, action: string): Promise<void> {
  if (await identityManagedHere(db, userId)) return;
  throw new AppError(
    'INVALID_STATE',
    `This person's KitStak account is shared with another organization, so you cannot ${action} from this warehouse. They manage it themselves.`,
  );
}

/** The core user id registered under an email, or null. */
export async function findCoreUserIdByEmail(db: AppDb, email: string): Promise<string | null> {
  const [row] = await identityStatement(db, async (identity) =>
    identity.select({ id: user.id }).from(user).where(eq(user.email, email.trim().toLowerCase())).limit(1),
  );
  return row?.id ?? null;
}

/** Whether a core user is a member of the organization owning this warehouse. */
export async function isWarehouseOrgMember(db: AppDb, userId: string): Promise<boolean> {
  const orgId = await warehouseOrgId(db);
  const row = (
    await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, orgId)))
      .limit(1)
  )[0];
  return !!row && !isSuspendedMember(row.role);
}

/**
 * The role of the newest open invite of `email` to the organization owning this warehouse (sent
 * in the Portal or the CRM, for example to manage billing only), or null with none. Such a person
 * is not a member until they accept.
 */
export async function pendingWarehouseOrgInviteRole(
  db: AppDb,
  email: string,
  now: Date = new Date(),
): Promise<string | null> {
  const orgId = await warehouseOrgId(db);
  const row = (
    await db
      .select({ role: invitation.role })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, orgId),
          sql`lower(${invitation.email}) = ${email.trim().toLowerCase()}`,
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, now),
        ),
      )
      .orderBy(desc(invitation.createdAt))
      .limit(1)
  )[0];
  return row ? (row.role ?? 'member') : null;
}

export interface CoreIdentityInput {
  /** The wms.users id — MUST be a uuid string (core."user".id is uuid). */
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  /** Plaintext → hashed with the Better Auth default (scrypt). */
  readonly password?: string;
  /** Precomputed hash stored verbatim (seeds/migration pass bcrypt; compat verifies it). */
  readonly passwordHash?: string;
  readonly legacyRole: WmsLegacyRole;
  readonly userType: string;
  readonly isApiUser: boolean;
  readonly allClients: boolean;
  readonly preferences?: Record<string, unknown>;
  readonly passwordChangedAt?: Date | null;
  readonly createdAt?: Date;
  /**
   * Seed/bootstrap ONLY: delete a different core identity already holding this email (a
   * previous seed's leftover). Application flows never set it — they refuse the clash.
   */
  readonly replaceEmailClash?: boolean;
  /**
   * Demo seed ONLY: the new identity is born with a verified email, so the demo logins behave like
   * people who proved their mailbox. Application flows never set it (billing review round 5): an
   * account one person makes for another person's address is born unverified, and only the
   * mailbox can prove the mailbox (the emailed code, or the proof in an invite email).
   */
  readonly seedVerified?: boolean;
}

/**
 * Creates (or refreshes) the full core identity for a WMS user: core."user" +
 * credential core.account + core.member of the warehouse's org + the warehouse's
 * user_profiles row. Idempotent: re-running (bootstrap, reseeding) updates in place.
 *
 * Multi-org safety: an identity that also belongs to ANOTHER organization keeps its own
 * name, email and credential (only the warehouse-local profile and membership are written),
 * and an existing owner/admin/member/viewer membership is never changed (`orgRoleForWmsUser`).
 */
export async function upsertCoreIdentity(db: AppDb, input: CoreIdentityInput): Promise<void> {
  const createdAt = input.createdAt ?? new Date();
  const email = input.email.trim().toLowerCase();
  const hash =
    input.passwordHash ?? (input.password !== undefined ? await hashPassword(input.password) : null);

  const orgId = await warehouseOrgId(db, createdAt);

  // An email already held by a DIFFERENT core identity. Application flows refuse it (an
  // admin must never be able to delete someone's account by typing their email). Reseeding
  // (`replaceEmailClash`) removes a previous seed's leftover — sessions/accounts/members/
  // profile cascade — and only when that identity belongs to no other organization.
  const emailClash = await findCoreUserIdByEmail(db, email);
  if (emailClash && emailClash !== input.userId) {
    if (!input.replaceEmailClash || !(await identityManagedHere(db, emailClash))) {
      throw new AppError('VALIDATION', 'This email already belongs to another KitStak account', {
        fieldErrors: { email: ['This email already belongs to another KitStak account'] },
      });
    }
    await identityStatement(db, async (identity) => identity.delete(user).where(eq(user.id, emailClash)));
  }

  const shared = !(await identityManagedHere(db, input.userId));
  await identityStatement(db, async (identity) => {
    await identity
      .insert(user)
      .values({
        id: input.userId,
        name: input.name,
        email,
        // Born unverified (billing review round 5). Nobody has shown they own this mailbox yet: the
        // warehouse admin typed the address. `email_verified` is the proof every invite door trusts.
        emailVerified: input.seedVerified === true,
        createdAt,
        updatedAt: createdAt,
      })
      .onConflictDoUpdate({
        target: user.id,
        // A shared identity's name/email are its owner's to change (no-op update).
        set: shared
          ? { updatedAt: new Date() }
          : {
              name: input.name,
              email,
              // A new address is a new mailbox nobody has proven. The flag never moves with it.
              emailVerified: sql`CASE WHEN lower(${user.email}) = ${email} THEN ${user.emailVerified} ELSE false END`,
              updatedAt: new Date(),
            },
      });
  });
  // A password someone else types is only for an account whose mailbox nobody has proven yet. Once
  // the owner proved it (the emailed code), the password is theirs alone (review round 5).
  if (hash !== null && !shared && (input.seedVerified === true || !(await mailboxProven(db, input.userId)))) {
    await identityStatement(db, async (identity) => {
      await identity
        .delete(account)
        .where(and(eq(account.userId, input.userId), eq(account.providerId, CREDENTIAL_PROVIDER)));
      await identity.insert(account).values({
        id: randomUUID(),
        accountId: input.userId,
        providerId: CREDENTIAL_PROVIDER,
        userId: input.userId,
        password: hash,
        createdAt,
        updatedAt: createdAt,
      });
    });
  }

  const membership = (
    await db
      .select({ id: member.id, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, input.userId)))
      .limit(1)
  )[0];
  // Warehouse only for people the WMS adds; existing members keep their role (`orgRoleForWmsUser`).
  const orgRole = orgRoleForWmsUser(membership?.role ?? null);
  if (orgRole !== null) {
    // Only a role that held no seat is written here, and `warehouse` uses none
    // (`CATALOG.freeRoles`), so this passes. It stays as the guard that a role written by the WMS
    // never goes past the plan's seats (docs/billing/SPEC.md P6, billing review round 2).
    const { assertSeatAvailable } = await import('@/server/auth/plan');
    await assertSeatAvailable(db, orgId, orgRole);
    if (!membership) {
      await db.insert(member).values({
        id: randomUUID(),
        organizationId: orgId,
        userId: input.userId,
        role: orgRole,
        createdAt,
      });
    } else {
      // A concurrent suspension or role change wins over this profile save.
      await db
        .update(member)
        .set({ role: orgRole })
        .where(and(eq(member.id, membership.id), eq(member.role, membership.role)));
    }
  }

  await db
    .insert(userProfiles)
    .values({
      userId: input.userId,
      legacyRole: input.legacyRole,
      userType: input.userType,
      isApiUser: input.isApiUser,
      allClients: input.allClients,
      preferences: input.preferences ?? {},
      passwordChangedAt: input.passwordChangedAt ?? null,
    })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: {
        legacyRole: input.legacyRole,
        userType: input.userType,
        isApiUser: input.isApiUser,
        allClients: input.allClients,
        ...(input.passwordChangedAt !== undefined ? { passwordChangedAt: input.passwordChangedAt } : {}),
      },
    });
}

/**
 * Keeps core."user" name/email in sync with a wms.users edit. A changed address is a new mailbox
 * nobody has proven, so `email_verified` goes back to false with it (billing review round 5):
 * otherwise a verified account could be moved onto an address someone else was invited with.
 */
export async function syncCoreUser(
  db: AppDb,
  userId: string,
  fields: { readonly email?: string; readonly name?: string },
): Promise<void> {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (fields.email !== undefined) {
    const email = fields.email.trim().toLowerCase();
    set.email = email;
    set.emailVerified = sql`CASE WHEN lower(${user.email}) = ${email} THEN ${user.emailVerified} ELSE false END`;
  }
  if (fields.name !== undefined) set.name = fields.name;
  await identityStatement(db, async (identity) => {
    await identity.update(user).set(set).where(eq(user.id, userId));
  });
}

/** Verifies a password against the core credential account (bcrypt-compat aware). */
export async function verifyCredentialPassword(
  db: AppDb,
  userId: string,
  password: string,
): Promise<boolean> {
  const row = (
    await identityStatement(db, async (identity) =>
      identity
        .select({ password: account.password })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)))
        .limit(1),
    )
  )[0];
  if (!row?.password) return false;
  if (isBcryptHash(row.password)) {
    try {
      return await bcrypt.compare(password, row.password);
    } catch {
      return false;
    }
  }
  return await verifyPassword({ hash: row.password, password });
}

/**
 * Sets a new credential password (Better Auth scrypt), stamps the WMS profile and
 * clears any lockout. `passwordChangedAt: null` marks the password as expired
 * (admin reset → forced change).
 */
export async function setCredentialPassword(
  db: AppDb,
  userId: string,
  password: string,
  options: { readonly passwordChangedAt?: Date | null } = {},
  now: Date = new Date(),
): Promise<void> {
  const hash = await hashPassword(password);
  await identityStatement(db, async (identity) => {
    const existing = (
      await identity
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)))
        .limit(1)
    )[0];
    if (existing) {
      await identity
        .update(account)
        .set({ password: hash, updatedAt: now })
        .where(eq(account.id, existing.id));
    } else {
      await identity.insert(account).values({
        id: randomUUID(),
        accountId: userId,
        providerId: CREDENTIAL_PROVIDER,
        userId,
        password: hash,
        createdAt: now,
        updatedAt: now,
      });
    }
  });
  const changedAt = options.passwordChangedAt === undefined ? now : options.passwordChangedAt;
  await db.update(userProfiles).set({ passwordChangedAt: changedAt }).where(eq(userProfiles.userId, userId));
  const legacy = (
    await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
  )[0];
  if (legacy) await clearLockoutState(db, legacy.email);
}

/**
 * Deletes the credential `core.account` row (auth review 2026-11-11, H3): the shared
 * tables have no banned/active column Better Auth checks, so removing the credential is
 * what makes password sign-in die on EVERY instance (CRM included) when WMS deactivates
 * a user. Reactivation deliberately does NOT restore it — the admin password-reset flow
 * (`resetUserPassword` → `setCredentialPassword`) issues the new credential.
 */
export async function deleteCredentialAccount(db: AppDb, userId: string): Promise<boolean> {
  const removed = await identityStatement(db, async (identity) =>
    identity
      .delete(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)))
      .returning({ id: account.id }),
  );
  return removed.length > 0;
}

/**
 * Switches a person's KitStak account off, for every app: the block row the shared sign in layer
 * reads at every door (`core.sign_in_blocks`, see `@kitstak/auth` sign-in-block.ts), every session
 * ended, and the password row removed as a second lock. Since billing review round 4 the block row
 * is the fact; before it, a missing password row was, and "Forgot password" could bring the person
 * back. Only for an identity this warehouse manages (`identityManagedHere`).
 */
export async function switchOffSignIn(db: AppDb, userId: string, blockedBy?: string | null): Promise<void> {
  await deleteCredentialAccount(db, userId);
  await identityStatement(db, async (identity) =>
    blockSignIn(identity as unknown as RawSqlExecutor, { userId, blockedBy: blockedBy ?? null }),
  );
}

/**
 * Switches the account back on. The password is not brought back: an administrator resets it, or
 * the person uses "Forgot password" in the Portal.
 */
export async function switchOnSignIn(db: AppDb, userId: string): Promise<void> {
  await identityStatement(db, async (identity) =>
    unblockSignIn(identity as unknown as RawSqlExecutor, userId),
  );
}

/** Clears the password-policy plugin's lockout row for an email. */
export async function clearLockoutState(db: AppDb, email: string): Promise<void> {
  await identityStatement(db, async (identity) =>
    identity.delete(passwordPolicyState).where(eq(passwordPolicyState.email, email.trim().toLowerCase())),
  );
}

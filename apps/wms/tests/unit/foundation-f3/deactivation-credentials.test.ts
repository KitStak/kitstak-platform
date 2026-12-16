/**
 * Round-2 residuals NEW-2 (auth review 2026-11-11): the shared credential
 * `core.account` row must never exist for an inactive user.
 *
 *  - `resetUserPassword` refuses inactive users (a reset would otherwise re-create the
 *    credential and silently reactivate password sign-in on every instance, CRM included);
 *  - `updateUser` deletes/skips the credential whenever the RESULTING state is inactive —
 *    not only on the active→inactive transition — so a password submitted while editing
 *    an already-inactive user cannot resurrect it.
 */
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { account } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { users } from '@/server/db/schema';
import { assignRole, seededDb, type SeededDb } from './fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { buildAuthContext } = await import('@/server/auth/context');
const { deleteCredentialAccount } = await import('@/server/auth/credentials');
const { resetUserPassword, updateUser, setUsersActive } = await import('@/server/repositories/users');
const { verifyCredentialPassword } = await import('@/server/auth/credentials');

const ACTOR = { userId: null, source: 'test' } as const;

async function adminAuth(db: SeededDb['db'], adminId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, adminId)).limit(1);
  if (!row) throw new Error('missing admin fixture');
  return await buildAuthContext(db, {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    userType: row.userType,
    allClients: row.allClients,
    isApiUser: row.isApiUser,
    sessionId: 's-test',
    sessionVersion: row.sessionVersion,
    sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    orgId: '00000000-0000-4000-8000-000000000000',
    orgName: 'KitStak',
    orgSlug: 'kitstak',
    tenantSchema: 'wms',
  });
}

async function credentialRow(db: SeededDb['db'], userId: string) {
  return (
    await db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
      .limit(1)
  )[0];
}

function saveInput(email: string, isActive: boolean, password: string, roleId: string) {
  return {
    firstName: 'Vera',
    lastName: 'Viewer',
    email,
    userType: 'Operation' as const,
    sendWelcomeEmail: false,
    isActive,
    password,
    confirmPassword: password,
    roleIds: [roleId],
    warehouseIds: [current.ids.wh1],
    allClients: true,
    clientIds: [],
    version: undefined,
  };
}

describe('NEW-2: inactive users never hold a shared credential', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await current.close();
  });

  it('T-08 global WMS grants require Core transfer before profile or bulk deactivation', async () => {
    current = await seededDb();
    const { db, ids, pg } = current;
    const auth = await adminAuth(db, ids.admin);
    await assignRole(current, ids.viewer, 'viewer-core', []);
    await pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
    await pg.query(
      `INSERT INTO core.member_roles(org_id,user_id,app,template,scopes)
       SELECT organization_id,user_id,'wms','wms.admin','{"warehouse":"all","client":"all"}'
       FROM core.member WHERE user_id=$1`,
      [ids.viewer],
    );
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    const input = {
      ...saveInput('viewer@kitstak.io', false, '', 'role-viewer-core'),
      allClients: false,
      clientIds: [ids.c1],
    };
    await expect(updateUser(db, auth, ACTOR, ids.viewer, input)).rejects.toThrow(
      /administrator role in Core/,
    );
    const result = await setUsersActive(db, auth, ACTOR, [ids.viewer], false);
    expect(result.failed).toMatchObject([{ id: ids.viewer, code: 'INVALID_STATE' }]);
    expect(await credentialRow(db, ids.viewer)).toBeTruthy();

    // A stale local admin label does not protect a person with only a scoped grant.
    await pg.query(
      `UPDATE core.member_roles SET scopes='{"warehouse":["wh-1"],"client":"all"}' WHERE user_id=$1`,
      [ids.viewer],
    );
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, ids.viewer));
    await db.update(users).set({ role: 'viewer' }).where(eq(users.id, ids.admin));
    expect((await setUsersActive(db, auth, ACTOR, [ids.viewer], false)).succeeded).toEqual([ids.viewer]);
    expect(await credentialRow(db, ids.viewer)).toBeUndefined();
  }, 90_000);

  it('resetUserPassword refuses an inactive user and leaves no credential behind', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await current.db.update(users).set({ isActive: false }).where(eq(users.id, current.ids.viewer));
    await deleteCredentialAccount(current.db, current.ids.viewer);

    await expect(resetUserPassword(current.db, auth, ACTOR, current.ids.viewer)).rejects.toThrow(/inactive/i);
    expect(await credentialRow(current.db, current.ids.viewer)).toBeUndefined();

    // Control: an ACTIVE user still gets the temporary-password reset.
    const reset = await resetUserPassword(current.db, auth, ACTOR, current.ids.operator);
    expect(reset.email).toBe('op@kitstak.io');
    expect(await verifyCredentialPassword(current.db, current.ids.operator, reset.temporaryPassword)).toBe(
      true,
    );
  });

  it('updateUser deletes the credential on an active→inactive edit, even with a password submitted', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await assignRole(current, current.ids.viewer, 'viewer-x', []);
    expect(await credentialRow(current.db, current.ids.viewer)).toBeTruthy();

    await updateUser(
      current.db,
      auth,
      ACTOR,
      current.ids.viewer,
      saveInput('viewer@kitstak.io', false, 'Fresh!pass2026x', 'role-viewer-x'),
    );
    expect(await credentialRow(current.db, current.ids.viewer)).toBeUndefined();
  });

  it('updateUser keeps an ALREADY-inactive user credential-less when a password is submitted (resulting state, not transition)', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await assignRole(current, current.ids.viewer, 'viewer-y', []);
    await current.db.update(users).set({ isActive: false }).where(eq(users.id, current.ids.viewer));
    await deleteCredentialAccount(current.db, current.ids.viewer);

    // Before the fix this inactive→inactive edit re-created the credential from the
    // submitted password (the delete only ran on the active→inactive transition).
    await updateUser(
      current.db,
      auth,
      ACTOR,
      current.ids.viewer,
      saveInput('viewer@kitstak.io', false, 'Fresh!pass2026x', 'role-viewer-y'),
    );
    expect(await credentialRow(current.db, current.ids.viewer)).toBeUndefined();
  });

  it('updateUser with an active resulting state still sets a submitted password', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await assignRole(current, current.ids.viewer, 'viewer-z', []);

    await updateUser(
      current.db,
      auth,
      ACTOR,
      current.ids.viewer,
      saveInput('viewer@kitstak.io', true, 'Fresh!pass2026x', 'role-viewer-z'),
    );
    expect(await credentialRow(current.db, current.ids.viewer)).toBeTruthy();
    expect(await verifyCredentialPassword(current.db, current.ids.viewer, 'Fresh!pass2026x')).toBe(true);
  });
});

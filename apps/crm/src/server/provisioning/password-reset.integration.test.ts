/** The password reset against the dev Postgres. Skipped locally without one, fails in CI. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, databaseAvailable } from '@/server/services/__tests__/db-fixture';

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

describe.skipIf(!available)('password reset (integration)', async () => {
  const { eq, inArray, sql } = await import('drizzle-orm');
  const { wmsSchemaNameForOrg, wmsTable } = await import('@kitstak/db/wms-tenants');
  const { hashPassword, verifyPassword } = await import('better-auth/crypto');
  const { createPgClient, schema } = await import('@kitstak/db/client-pg');
  const { isPasswordChangeRequired } = await import('@kitstak/db/password-change');
  const { findResetTarget, resetAccountPassword } = await import('./password-reset');
  const { account, passwordChangeRequired, passwordPolicyState, session, signInBlocks, user, wmsTenants } =
    schema;

  const client = createPgClient(process.env.DATABASE_URL ?? '', { max: 1 });
  const { db } = client;
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  const ids: Record<string, string> = {};
  const emails: Record<string, string> = {};
  let oldHash = '';
  let warehouse = '';

  const hashOf = async (key: string) =>
    (await db.select({ password: account.password }).from(account).where(eq(account.userId, ids[key]!)))[0]
      ?.password ?? '';
  const sessionsOf = async (key: string) =>
    (await db.select({ id: session.id }).from(session).where(eq(session.userId, ids[key]!))).length;

  beforeAll(async () => {
    fixture = await createTestOrgs([
      {
        key: 'reset',
        users: { lost: 'admin', other: 'member', off: 'member', bare: 'member', empty: 'member' },
      },
    ]);
    for (const [key, entry] of Object.entries(fixture.orgs.reset!.users)) ids[key] = entry.id;
    const people = await db
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(inArray(user.id, Object.values(ids)));
    for (const [key, id] of Object.entries(ids))
      emails[key] = people.find((person) => person.id === id)!.email;
    oldHash = await hashPassword('the old password 1');
    for (const key of ['lost', 'other', 'off']) {
      await db.insert(account).values({
        accountId: ids[key]!,
        providerId: 'credential',
        userId: ids[key]!,
        password: oldHash,
        updatedAt: new Date(),
      });
      await db.insert(session).values({
        userId: ids[key]!,
        token: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
        updatedAt: new Date(),
      });
    }
    await db
      .insert(passwordChangeRequired)
      .values({ userId: ids.lost!, credentialHash: oldHash, reason: 'admin_reset' });
    await db.insert(passwordPolicyState).values({
      email: emails.lost!,
      failedLoginCount: 0,
      lockedUntil: new Date(Date.now() + 900_000),
    });
    await db.insert(signInBlocks).values({ userId: ids.off! });
    await db.insert(account).values({
      accountId: ids.empty!,
      providerId: 'credential',
      userId: ids.empty!,
      updatedAt: new Date(),
    });
    // A warehouse with the one table the reset writes to.
    const orgId = fixture.orgs.reset!.orgId;
    warehouse = wmsSchemaNameForOrg(orgId);
    await db.execute(sql`CREATE SCHEMA ${sql.identifier(warehouse)}`);
    await db.execute(sql`CREATE TABLE ${wmsTable(warehouse, 'users')} (LIKE wms.users INCLUDING DEFAULTS)`);
    for (const key of ['lost', 'other'])
      await db.execute(sql`
        INSERT INTO ${wmsTable(warehouse, 'users')} (id, email, name, password_hash, role, created_at, updated_at)
        VALUES (${ids[key]!}, ${emails[key]!}, ${key}, 'x', 'viewer', '2026-01-01', '2026-01-01')`);
    await db.insert(wmsTenants).values({ orgId, schemaName: warehouse, status: 'active' });
  });

  afterAll(async () => {
    if (emails.lost) await db.delete(passwordPolicyState).where(eq(passwordPolicyState.email, emails.lost));
    if (warehouse) await db.execute(sql`DROP SCHEMA IF EXISTS ${sql.identifier(warehouse)} CASCADE`);
    await fixture?.cleanup();
    await client.close();
  });

  it('sets the password, ends the sessions, clears the lockout and lifts the forced change', async () => {
    expect(await isPasswordChangeRequired(db, ids.lost!)).toBe(true);
    const target = await findResetTarget(db, emails.lost!);
    const result = await resetAccountPassword(db, target, await hashPassword('the new password 2'));

    expect(result).toEqual({ sessionsEnded: 1 });
    expect(await verifyPassword({ hash: await hashOf('lost'), password: 'the new password 2' })).toBe(true);
    expect(await verifyPassword({ hash: await hashOf('lost'), password: 'the old password 1' })).toBe(false);
    expect(await sessionsOf('lost')).toBe(0);
    expect(await isPasswordChangeRequired(db, ids.lost!)).toBe(false);
    expect(
      await db.select().from(passwordPolicyState).where(eq(passwordPolicyState.email, emails.lost!)),
    ).toEqual([]);
  });

  it('tells the warehouse that the password is new, for this person only', async () => {
    const { rows } = await db.execute(
      sql`SELECT id, password_changed_at AS changed FROM ${wmsTable(warehouse, 'users')}`,
    );
    const changedOf = (key: string) => rows.find((row) => row.id === ids[key])?.changed;
    expect(Date.parse(String(changedOf('lost')))).toBeGreaterThan(Date.now() - 60_000);
    expect(changedOf('other')).toBeNull();
  });

  it('leaves everyone else alone', async () => {
    expect(await hashOf('other')).toBe(oldHash);
    expect(await sessionsOf('other')).toBe(1);
  });

  it('refuses an account that is switched off, has no password or does not exist', async () => {
    await expect(findResetTarget(db, emails.off!)).rejects.toThrow('switched off');
    await expect(findResetTarget(db, emails.bare!)).rejects.toThrow('found 0');
    await expect(findResetTarget(db, emails.empty!)).rejects.toThrow('found 0');
    await expect(findResetTarget(db, `${randomUUID()}@test.example`)).rejects.toThrow('No account');
  });

  it('checks again when it writes: an account switched off meanwhile keeps its password', async () => {
    const off = { userId: ids.off!, name: 'off reset', email: emails.off! };
    await expect(resetAccountPassword(db, off, 'x')).rejects.toThrow('switched off');
    expect(await hashOf('off')).toBe(oldHash);
    expect(await sessionsOf('off')).toBe(1);
  });
});

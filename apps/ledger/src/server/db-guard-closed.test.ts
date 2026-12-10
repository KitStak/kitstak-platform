/**
 * The guard fails closed in production (owner decision 2026-12-01): when the plain role cannot be
 * used, a workspace statement is refused and never runs as the login role. No database needed.
 */
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuardedDb } from '@/server/db';
import { asSystem, dbGuardOn, DbGuardError, withOrg } from '@/server/db/scope';

const ORG = '11111111-1111-4111-8111-111111111111';
const result = (rows: unknown[]) => ({ rows, rowCount: rows.length, fields: [], command: 'SELECT', oid: 0 });

/** An app pool whose database has no plain role, and an owner pool that records what reached it. */
function pools() {
  const client = {
    query: async (text: string) =>
      result(/from pg_roles r/.test(text) ? [{ login: 'app', step_out: true }] : []),
    release: () => undefined,
  };
  const owner = { query: vi.fn(async () => result([{ one: 1 }])), connect: vi.fn(async () => client) };
  return { app: { connect: async () => client } as unknown as pg.Pool, owner };
}

describe('the database guard when the plain role cannot be used', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('refuses statements and transactions in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    const { app, owner } = pools();
    const db = createGuardedDb(app, () => owner as unknown as pg.Pool);
    await expect(withOrg(ORG, () => db.execute(sql`select 1`))).rejects.toMatchObject({
      cause: expect.any(DbGuardError),
    });
    await expect(withOrg(ORG, () => db.transaction(async (tx) => tx.execute(sql`select 1`)))).rejects.toThrow(
      /guard/i,
    );
    expect(owner.query).not.toHaveBeenCalled();
    expect(owner.connect).not.toHaveBeenCalled();
  });

  it('cannot be switched off in production, not even by a forgotten flag', () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const flag of ['', '0', 'off']) {
      vi.stubEnv('LEDGER_DB_GUARD', flag);
      expect(dbGuardOn(), flag).toBe(true);
    }
    vi.stubEnv('NODE_ENV', 'development');
    expect(dbGuardOn()).toBe(false);
  });

  it('still lets cross workspace system work through in production (sign in, health)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const { app, owner } = pools();
    const db = createGuardedDb(app, () => owner as unknown as pg.Pool);
    await asSystem('test', () => db.execute(sql`select 1`));
    expect(owner.query).toHaveBeenCalledTimes(1);
  });

  it('keeps running as the login role outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    const { app, owner } = pools();
    const db = createGuardedDb(app, () => owner as unknown as pg.Pool);
    await withOrg(ORG, () => db.execute(sql`select 1`));
    expect(owner.query).toHaveBeenCalledTimes(1);
  });
});

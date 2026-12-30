/** Work inside a transaction that reads on a second connection finishes while the pool is full (F-250). */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createOwnerHandle } from './db-scope';
import { createGuardedDb } from './guarded-db';
import { databaseReady, TEST_DATABASE_URL } from './programs/test-support';
import { transactionDepth } from './reserve-pool';

const ready = await databaseReady();

describe.skipIf(!ready)('transactions that hold every connection', () => {
  const guard = createGuardedDb({
    app: 'pulse',
    label: 'Pulse',
    globalPrefix: '__kitstakReservePoolTest',
    schema: {},
    guardRole: () => 'pulse_app',
    probeTable: 'pulse.jobs',
    missingRoleHint: 'Run the migrations.',
    grantsFile: 'drizzle/0009_db_guard_role.sql',
    databaseUrl: () => TEST_DATABASE_URL,
    ownerDatabaseUrl: () => undefined,
    poolMax: () => 2,
    assertPool: () => undefined,
    scope: {
      guardSetup: () => null,
      dbGuardOn: () => false,
      dbGuardRequired: () => false,
      notePermissionDenied: () => undefined,
      systemOrg: () => undefined,
      currentDbScope: () => null,
    },
    units: { current: () => null, nestedTransaction: () => undefined },
  });
  const owner = (): pg.Pool => guard.getOwnerPool();
  const pid = sql`select pg_backend_pid() as pid`;
  afterAll(() => guard.getPool().end());

  it('read on the app handle and on the owner handle at the same moment', async () => {
    let waiting = 2;
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => (open = resolve));
    const save = () =>
      guard.db.transaction(async (tx) => {
        const mine = (await tx.execute(pid)).rows[0]!.pid;
        if (--waiting === 0) open();
        await both; // Both connections of the pool are held from here on.
        const side = (await guard.db.execute(pid)).rows[0]!.pid;
        const sibling = (await drizzle(owner()).execute(pid)).rows[0]!.pid;
        return { mine, side, sibling };
      });
    const saved = await Promise.all([save(), save()]);
    for (const row of saved) {
      expect(row.side).not.toBe(row.mine);
      expect(row.sibling).not.toBe(row.mine);
    }
    expect(guard.getPool().totalCount).toBe(2);
  });

  it('open transactions of their own inside it, which read again', async () => {
    const work = () =>
      guard.db.transaction(() =>
        guard.db.transaction(async () => {
          expect(transactionDepth()).toBe(2);
          return (await guard.db.execute(sql`select 1 as one`)).rows[0]!.one;
        }),
      );
    await expect(Promise.all(Array.from({ length: 8 }, work))).resolves.toEqual(Array(8).fill(1));
    expect(transactionDepth()).toBe(0);
  });

  it('read again on the owner handle of the sign in library', async () => {
    const system = createOwnerHandle('__kitstakReservePoolTestSystemDb', () => drizzle(owner()));
    const signIn = () =>
      system.transaction(async () => (await system.execute(sql`select 1 as one`)).rows[0]!.one);
    await expect(Promise.all(Array.from({ length: 8 }, signIn))).resolves.toEqual(Array(8).fill(1));
  });
});

/**
 * Ledger's door into Pulse months (docs/ledger/SPEC.md 9.4) on a seeded database (DATABASE_URL).
 * Every write runs in a transaction that is rolled back, so nothing stays.
 *
 * Proves: the lock closes the month as closed by Ledger with its snapshot pending and writes Pulse's
 * activity row; a failure after the lock in the caller's transaction leaves the month open; a
 * reopen needs a closed month; the door refuses a workspace other than the one Ledger set; and the
 * reads answer for the seeded org and null for a bad id.
 */
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
  getCloseReadiness,
  getEarnedBilled,
  getReadyToBill,
  lockMonthForLedger,
  reopenMonthForLedger,
  rowsOf,
  type BridgeExecutor,
} from './index';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 1500 });
const db = drizzle(pool) as unknown as BridgeExecutor;
/** A month far in the past that no seed closes. */
const MONTH = '2001-03';

async function findOrg(): Promise<string | null> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regprocedure('pulse.ledger_set_month(uuid, uuid, date, boolean, text)') is not null as ok",
    );
    if (rows[0]?.ok !== true) return null;
    const org = await pool.query<{ id: string }>(
      "select o.id from core.organization o where o.slug = 'kitstak' and exists (select 1 from pulse.jobs j where j.org_id = o.id)",
    );
    return org.rows[0]?.id ?? null;
  } catch {
    return null;
  }
}

const orgId = await findOrg();

class Rollback extends Error {}

async function inRolledBack(fn: (tx: BridgeExecutor) => Promise<void>): Promise<void> {
  await expect(
    db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback('rollback');
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const periodOf = async (tx: BridgeExecutor) =>
  rowsOf<{ status: string; closed_via: string; snapshot_pending: boolean }>(
    await tx.execute(
      sql`select status, closed_via, snapshot_pending from pulse.periods where org_id = ${orgId}::uuid and period_month = ${`${MONTH}-01`}::date`,
    ),
  )[0] ?? null;

afterAll(async () => {
  await pool.end();
});

describe.skipIf(!orgId)('Ledger closes Pulse months on the seeded database', () => {
  it('locks the month as closed by Ledger, writes the activity row, and opens it again with the reason', async () => {
    await inRolledBack(async (tx) => {
      expect(await lockMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH })).toEqual({
        done: true,
        alreadyClosed: false,
      });
      expect(await periodOf(tx)).toEqual({ status: 'closed', closed_via: 'ledger', snapshot_pending: true });
      expect(await lockMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH })).toEqual({
        done: true,
        alreadyClosed: true,
      });
      expect(
        await reopenMonthForLedger(
          tx,
          { orgId: orgId!, userId: null },
          { month: MONTH, reason: 'A bill came in late' },
        ),
      ).toEqual({ done: true, alreadyClosed: false });
      expect((await periodOf(tx))?.status).toBe('open');
      const verbs = rowsOf<{ verb: string }>(
        await tx.execute(
          sql`select verb from pulse.activity where org_id = ${orgId}::uuid and meta ->> 'periodMonth' = ${`${MONTH}-01`} order by created_at, verb`,
        ),
      ).map((row) => row.verb);
      expect(verbs.sort()).toEqual(['period.closed', 'period.reopened']);
    });
  });

  it('a failure after the lock in the same transaction leaves the month open', async () => {
    await inRolledBack(async (tx) => {
      await lockMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH });
    });
    expect(await periodOf(db)).toBeNull();
  });

  it('reopening a month that is not closed says so, and bad input changes nothing', async () => {
    await inRolledBack(async (tx) => {
      expect(
        await reopenMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH, reason: 'why' }),
      ).toEqual({ done: false, reason: 'not_closed' });
      expect(await lockMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: '2001-13-01' })).toEqual({
        done: false,
        reason: 'bad_input',
      });
      expect(
        await reopenMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH, reason: '  ' }),
      ).toEqual({ done: false, reason: 'bad_input' });
    });
  });

  it('refuses a workspace other than the one Ledger set', async () => {
    const error = await db
      .transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('ledger.org_id', '00000000-0000-4000-8000-000000000009', true)`,
        );
        await lockMonthForLedger(tx, { orgId: orgId!, userId: null }, { month: MONTH });
      })
      .then(
        () => null,
        (failure: { cause?: { code?: string; message?: string } }) => failure.cause ?? null,
      );
    expect(error).toMatchObject({ code: '42501', message: expect.stringMatching(/another workspace/) });
  });

  it('reads ready to bill, earned and billed, and close readiness; a bad id reads null', async () => {
    const ready = await getReadyToBill(db, orgId!);
    expect(ready).not.toBeNull();
    for (const row of ready!)
      expect(BigInt(row.notBilledCents)).toBe(BigInt(row.earnedCents) - BigInt(row.billedCents));
    const earned = await getEarnedBilled(db, orgId!, { through: '2100-12-31' });
    expect(earned?.every((row) => row.earnedCents !== row.billedCents)).toBe(true);
    const readiness = await getCloseReadiness(db, orgId!, { month: MONTH });
    expect(readiness).toMatchObject({ status: 'open', closedVia: null });
    expect(await getReadyToBill(db, 'nope')).toBeNull();
    expect(await getCloseReadiness(db, orgId!, { month: '2001-3' })).toBeNull();
  });
});

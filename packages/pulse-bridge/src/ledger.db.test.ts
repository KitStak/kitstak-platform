/**
 * Ledger's door into Pulse months (docs/ledger/SPEC.md 9.4) on a seeded database (DATABASE_URL).
 * Every write runs in a transaction that is rolled back, so nothing stays.
 *
 * Proves: the lock closes the month as closed by Ledger with its snapshot pending and writes Pulse's
 * activity row; a failure after the lock in the caller's transaction leaves the month open; a
 * reopen needs a closed month; the door refuses a workspace other than the one Ledger set; the
 * reads answer for the seeded org and null for a bad id; and the repeating cost months (F-130) count
 * only this workspace's live rows made by Pulse's own repeating costs.
 */
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
  getCloseReadiness,
  getEarnedBilled,
  getReadyToBill,
  getRepeatingCostMonths,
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

  it("reads the months Pulse's own repeating costs counted, for this workspace only (F-130)", async () => {
    await inRolledBack(async (tx) => {
      const other = '0f8fad5b-d9cb-469f-a165-70867728950e';
      await tx.execute(
        sql`insert into core.organization (id, name, slug, created_at) values (${other}::uuid, 'Other F-130', 'other-f130-bridge', now())`,
      );
      const add = (
        org: string,
        date: string,
        category: string,
        cents: number,
        source: string,
        ref: string | null,
        deleted = false,
      ) =>
        tx.execute(
          sql`insert into pulse.cost_entries (org_id, scope, cost_date, category, amount_cents, source, source_ref, deleted_at)
              values (${org}::uuid, 'company', ${date}::date, ${category}, ${cents}, ${source}, ${ref}, ${deleted ? sql`now()` : sql`null`})`,
        );
      const id = '11111111-1111-4111-8111-111111111111';
      await add(orgId!, '2001-03-01', 'rent', 150000, 'system', `repeat:${id}:2001-03`);
      await add(orgId!, '2001-04-01', 'rent', 150000, 'system', `repeat:${id}:2001-04`, true);
      await add(orgId!, '2001-03-15', 'utilities', 4000, 'system', `repeat:${other}:2001-03`);
      await add(orgId!, '2001-03-02', 'rent', 99, 'manual', null);
      await add(orgId!, '2001-03-03', 'rent', 98, 'ledger', 'ledger:line:x');
      await add(other, '2001-03-01', 'rent', 7, 'system', `repeat:${id}:2001-03`);
      expect(await getRepeatingCostMonths(tx, orgId!, { from: '2001-02', to: '2001-04' })).toEqual([
        { month: '2001-03', category: 'rent', rows: 1, amountCents: '150000' },
        { month: '2001-03', category: 'utilities', rows: 1, amountCents: '4000' },
      ]);
      expect(await getRepeatingCostMonths(tx, orgId!, { from: '2001-04', to: '2001-05' })).toEqual([]);
    });
    expect(await getRepeatingCostMonths(db, 'nope', { from: '2001-03', to: '2001-03' })).toBeNull();
    expect(await getRepeatingCostMonths(db, orgId!, { from: '2001-3', to: '2001-03' })).toBeNull();
    expect(await getRepeatingCostMonths(db, orgId!, { from: '2001-04', to: '2001-03' })).toBeNull();
    expect(await getRepeatingCostMonths(db, orgId!, { from: '2001-01', to: '2004-01' })).toBeNull();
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

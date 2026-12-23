/**
 * `invoice.paid.v1` from Ledger (EVT-06): Pulse answers it by reading Ledger again and keeps what
 * each invoice collected. The Ledger rows are real and so is the read; nothing is faked but the plan.
 * Runs under the database guard, so it also proves what Pulse 0041 allows. Skipped when no database
 * answers.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { publishFact } from '@kitstak/events';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { runLedgerSync } from './sync-ledger';
import { syncIfStale } from './test-exports';

const access = vi.hoisted(() => ({
  level: 'full' as 'full' | 'read_only' | 'locked',
  ledger: 'full' as 'full' | 'off',
}));
vi.mock('@/server/entitlements', async (original) => {
  const actual = await original<typeof import('@/server/entitlements')>();
  return {
    ...actual,
    orgPulseAccess: async () => access.level,
    orgSiblingLevels: async (...args: Parameters<typeof actual.orgSiblingLevels>) => ({
      ...(await actual.orgSiblingLevels(...args)),
      ledger: access.ledger,
    }),
  };
});

const ready = await databaseReady();
const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!ready)('invoice.paid.v1 reaches Pulse', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let stranger: DomainContext;
  let pool: Pool;
  const customers = new Map<string, string>();
  const accounts = new Map<string, string>();

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    org = await createTestOrg('pulse-paid-ev');
    other = await createTestOrg('pulse-paid-ev-b');
    owner = await org.member('owner', 'Cash Owner');
    stranger = await other.member('owner', 'Other Owner');
    for (const id of [org.orgId, other.orgId]) {
      await pool.query(
        `insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')
         on conflict do nothing`,
        [randomUUID(), id],
      );
      const customer = await pool.query<{ id: string }>(
        `insert into core.customers (org_id, name, code) values ($1, 'Apex Kits', 'APEX') returning id`,
        [id],
      );
      customers.set(id, customer.rows[0]!.id);
      const account = await pool.query<{ id: string }>(
        `insert into ledger.accounts (org_id, number, name, type, subtype) values ($1, '4100', 'Storage', 'revenue', 'revenue') returning id`,
        [id],
      );
      accounts.set(id, account.rows[0]!.id);
    }
  }, 60_000);
  afterAll(async () => {
    for (const o of [org, other]) {
      if (!o) continue;
      await pool.query('delete from ledger.invoices where org_id = $1', [o.orgId]);
      await o.destroy();
    }
    await pool?.end();
  });
  beforeEach(async () => {
    access.level = 'full';
    access.ledger = 'full';
    const ids = [[org.orgId, other.orgId]];
    await pool.query('delete from core.event_outbox where org_id = any($1::uuid[])', ids);
    await pool.query('delete from ledger.invoices where org_id = any($1::uuid[])', ids);
    await pool.query('delete from pulse.invoice_collections where org_id = any($1::uuid[])', ids);
    // A pull that ran a moment ago, so only an event can start the next one.
    for (const id of ids[0]!)
      await pool.query(
        `insert into pulse.sync_state (org_id, source, last_run_at) values ($1, 'ledger', now())
         on conflict (org_id, source) do update set locked_until = null, last_run_at = now()`,
        [id],
      );
  });

  let number = 0;
  /** A sent Ledger invoice of 100.00 as the payment left it. */
  async function invoice(
    state: { applied: number; credited?: number; issued?: string; sample?: boolean },
    orgId = org.orgId,
  ): Promise<string> {
    const id = randomUUID();
    const open = 10_000 - state.applied - (state.credited ?? 0);
    // One statement: Ledger checks when it commits that the lines add up to the invoice.
    await pool.query(
      `with inv as (
         insert into ledger.invoices (id, org_id, kind, number, status, customer_id, issue_date, subtotal_cents, total_cents,
                                      applied_cents, credited_cents, balance_cents, is_sample)
         values ($1, $2, 'invoice', $3, $4, $5, $6, 10000, 10000, $7, $8, $9, $10) returning org_id, id)
       insert into ledger.invoice_lines (org_id, invoice_id, description, unit_price, amount_cents, account_id)
       select org_id, id, 'Storage', 100, 10000, $11 from inv`,
      [
        id,
        orgId,
        `INV-${(number += 1)}`,
        open === 0 ? 'paid' : 'partially_paid',
        customers.get(orgId),
        state.issued ?? day(3),
        state.applied,
        state.credited ?? 0,
        open,
        state.sample ?? false,
        accounts.get(orgId),
      ],
    );
    return id;
  }
  /** The Ledger side: what recording a payment writes in its own transaction. */
  const paid = async (invoiceId: string, cents: string, orgId = org.orgId) =>
    expect(
      await publishFact(drizzle(pool), orgId, 'invoice.paid.v1', {
        actorId: null,
        entityId: invoiceId,
        entityVersion: 2,
        payload: {
          invoiceId,
          customerId: customers.get(orgId)!,
          amountPaidCents: cents,
          balanceCents: '0',
          currency: 'USD',
          paidAt: `${day(1)}T00:00:00.000Z`,
          sourceRefs: [randomUUID()],
        },
      }),
    ).toBe('published');
  const collected = async (orgId = org.orgId) =>
    Object.fromEntries(
      (
        await pool.query<{ invoice_id: string; collected: string; balance: string }>(
          `select invoice_id, collected_cents::text as collected, balance_cents::text as balance
             from pulse.invoice_collections where org_id = $1`,
          [orgId],
        )
      ).rows.map((row) => [row.invoice_id, [row.collected, row.balance]]),
    );
  const receipts = async (orgId = org.orgId) =>
    (
      await pool.query<{ closed: boolean; attempts: number }>(
        `select d.processed_at is not null as closed, d.attempts
           from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=$1 and d.consumer='pulse' and e.kind='invoice.paid.v1' order by e.sequence_no`,
        [orgId],
      )
    ).rows;

  it('stores what Ledger says was collected, not what the event says, and a repeat changes nothing', async () => {
    const id = await invoice({ applied: 4_000, credited: 1_000 });
    await paid(id, '99999');
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: true, attempts: 0 }]);
    // A credit lowers the balance and is not cash.
    expect(await collected()).toEqual({ [id]: ['4000', '5000'] });

    const stamp = async () =>
      (
        await pool.query('select id, updated_at from pulse.invoice_collections where org_id = $1', [
          org.orgId,
        ])
      ).rows;
    const before = await stamp();
    await paid(id, '4000');
    await syncIfStale(owner, 'cron');
    expect((await receipts()).map((row) => row.closed)).toEqual([true, true]);
    expect(await stamp()).toEqual(before);
  });

  it('the timed pull lands on the same row, follows money taken back and drops a voided invoice', async () => {
    const [kept, voided] = [await invoice({ applied: 10_000 }), await invoice({ applied: 2_500 })];
    const old = await invoice({ applied: 7_000, issued: day(900) });
    const sample = await invoice({ applied: 100, sample: true });
    await paid(kept, '10000');
    await syncIfStale(owner, 'cron');
    // An invoice older than the pull's window is still brought in when it is paid now.
    expect(await collected()).toEqual({
      [kept]: ['10000', '0'],
      [voided]: ['2500', '7500'],
      [old]: ['7000', '3000'],
    });
    expect(Object.keys(await collected())).not.toContain(sample);
    await pool.query(
      `update ledger.invoices set applied_cents = 0, balance_cents = 10000, status = 'sent' where id = $1`,
      [kept],
    );
    await pool.query(
      `update ledger.invoices set applied_cents = 0, balance_cents = 10000, status = 'void', void_reason = 'Wrong customer' where id = $1`,
      [voided],
    );
    expect((await runLedgerSync(owner, 'cron')).status).toBe('ok');
    expect(await collected()).toEqual({ [kept]: ['0', '10000'], [old]: ['7000', '3000'] });
    // The old one too, although it was issued before the window.
    await pool.query(
      `update ledger.invoices set applied_cents = 0, balance_cents = 10000, status = 'void', void_reason = 'Wrong customer', updated_at = now() where id = $1`,
      [old],
    );
    expect((await runLedgerSync(owner, 'cron')).status).toBe('ok');
    expect(await collected()).toEqual({ [kept]: ['0', '10000'] });
  });

  it('another workspace keeps its own event and its own rows', async () => {
    const mine = await invoice({ applied: 1_000 });
    const theirs = await invoice({ applied: 2_000 }, other.orgId);
    await paid(mine, '1000');
    await paid(theirs, '2000', other.orgId);
    await syncIfStale(owner, 'cron');
    expect(Object.keys(await collected())).toEqual([mine]);
    expect(await collected(other.orgId)).toEqual({});
    expect((await receipts(other.orgId)).map((row) => row.closed)).toEqual([false]);
    await syncIfStale(stranger, 'cron');
    expect(await collected(other.orgId)).toEqual({ [theirs]: ['2000', '8000'] });
    // Under the plain role each workspace reads and writes only its own rows.
    const seen = await withOrg(org.orgId, () =>
      db.execute(sql`select invoice_id::text from pulse.invoice_collections`),
    );
    expect(seen.rows).toEqual([{ invoice_id: mine }]);
    await expect(
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into pulse.invoice_collections (org_id, invoice_id, core_customer_id, issue_date, currency, total_cents, collected_cents, balance_cents)
              values (${other.orgId}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, current_date, 'USD', 1, 1, 0)`,
        ),
      ),
    ).rejects.toThrow();
    // That refusal is the point; any other one still fails the file.
    expect(dbGuardRefusals(true)).toHaveLength(1);
  });

  it('waits while Pulse is view only or a pull is running, and closes when Ledger is off (D5)', async () => {
    const id = await invoice({ applied: 1_000 });
    await paid(id, '1000');
    access.level = 'read_only';
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 0 }]);
    access.level = 'full';
    await pool.query(
      `update pulse.sync_state set locked_until = now() + interval '5 minutes' where org_id = $1 and source = 'ledger'`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 1 }]);
    expect(await collected()).toEqual({});
    await pool.query('update core.event_deliveries set available_at = now() where org_id = $1', [org.orgId]);
    access.ledger = 'off';
    await syncIfStale(owner, 'cron');
    expect((await receipts()).map((row) => row.closed)).toEqual([true]);
    expect(await collected()).toEqual({});
  });
});

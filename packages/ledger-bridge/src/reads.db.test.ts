/**
 * The money reads, the Pulse feed and the event writer against a seeded database (DATABASE_URL).
 * Skipped when the database, the ledger schema or the kitstak seed is not there. Writes happen only
 * inside a transaction that is rolled back.
 *
 * Proves: a balance equals open invoices less open credits less unapplied money, worked out here
 * from the rows; a person without `money:read` gets counts and no amounts; a stranger and a bad id
 * get `{ available: false }`; the feed carries only sent documents and never a labor account; an
 * event folds into one pending row; and a database without Ledger answers not installed.
 */
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
  emitLedgerEvent,
  feedForPulse,
  getAttentionCount,
  getCustomerBalance,
  getCustomerBalances,
  getMoneyTiles,
  getSetupSignals,
  listOpenInvoices,
  resetLedgerAvailability,
  type BridgeExecutor,
} from './index';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 1500 });
const db = drizzle(pool) as unknown as BridgeExecutor;

interface Seed {
  readonly orgId: string;
  readonly owner: string;
  readonly submitter: string;
  readonly customerId: string;
  readonly expectedBalance: string;
  readonly openCount: number;
}

async function findSeed(): Promise<Seed | null> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>("select to_regclass('ledger.invoices') is not null as ok");
    if (rows[0]?.ok !== true) return null;
    const people = await pool.query<{ org_id: string; owner: string | null; submitter: string | null }>(
      `select o.id as org_id,
              (select mr.user_id from ledger.member_roles mr join core.user u on u.id = mr.user_id where mr.org_id = o.id and u.email = 'admin@kitstak.io') as owner,
              (select mr.user_id from ledger.member_roles mr join core.user u on u.id = mr.user_id where mr.org_id = o.id and u.email = 'j.okafor@kitstak.io') as submitter
         from core.organization o where o.slug = 'kitstak'`,
    );
    const person = people.rows[0];
    if (!person?.owner || !person.submitter) return null;
    const customer = await pool.query<{ customer_id: string; open_count: number; expected: string }>(
      `select c.customer_id, c.open_count,
              (c.open_sum
                - coalesce((select sum(n.balance_cents) from ledger.invoices n where n.org_id = $1 and n.customer_id = c.customer_id and n.kind = 'credit_note' and n.status = 'open' and n.deleted_at is null), 0)
                - coalesce((select sum(p.unapplied_cents) from ledger.payments p where p.org_id = $1 and p.customer_id = c.customer_id and p.kind = 'received'), 0))::text as expected
         from (select customer_id, count(*)::int as open_count, sum(balance_cents) as open_sum from ledger.invoices
                where org_id = $1 and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null and balance_cents > 0
                group by customer_id order by sum(balance_cents) desc limit 1) c`,
      [person.org_id],
    );
    const row = customer.rows[0];
    if (!row) return null;
    return { orgId: person.org_id, owner: person.owner, submitter: person.submitter, customerId: row.customer_id, expectedBalance: row.expected, openCount: row.open_count };
  } catch {
    return null;
  }
}

const seed = await findSeed();

afterAll(async () => {
  await pool.end();
});

describe.skipIf(!seed)('ledger bridge money reads on the seeded database', () => {
  it('a balance is open invoices less open credits less unapplied money', async () => {
    const balance = await getCustomerBalance(db, { orgId: seed!.orgId, userId: seed!.owner }, { coreCustomerId: seed!.customerId });
    expect(balance.available).toBe(true);
    if (!balance.available) return;
    expect(balance.moneyHidden).toBe(false);
    expect(balance.balanceCents).toBe(seed!.expectedBalance);
    expect(balance.openCount).toBe(seed!.openCount);
    expect(balance.oldestOpen?.number).toMatch(/\S/);
  });

  it('a person without money:read sees counts and no amounts', async () => {
    const balance = await getCustomerBalance(db, { orgId: seed!.orgId, userId: seed!.submitter }, { coreCustomerId: seed!.customerId });
    expect(balance.available).toBe(true);
    if (!balance.available) return;
    expect(balance.moneyHidden).toBe(true);
    expect(balance.balanceCents).toBeNull();
    expect(balance.pastDueCents).toBeNull();
    expect(balance.openCount).toBe(seed!.openCount);
    const list = await listOpenInvoices(db, { orgId: seed!.orgId, userId: seed!.submitter }, { coreCustomerId: seed!.customerId });
    expect(list.available && list.invoices.every((invoice) => invoice.totalCents === null && invoice.balanceCents === null)).toBe(true);
  });

  it('the batch read agrees with the single read', async () => {
    const one = await getCustomerBalance(db, { orgId: seed!.orgId, userId: seed!.owner }, { coreCustomerId: seed!.customerId });
    const many = await getCustomerBalances(db, { orgId: seed!.orgId, userId: seed!.owner }, { coreCustomerIds: [seed!.customerId, 'not-a-uuid'] });
    expect(many.available && many.byCustomer[seed!.customerId]).toEqual(one);
  });

  it('a stranger and a bad id get no answer, never an error', async () => {
    const stranger = { orgId: seed!.orgId, userId: '00000000-0000-4000-8000-000000000000' };
    await expect(getCustomerBalance(db, stranger, { coreCustomerId: seed!.customerId })).resolves.toEqual({ available: false, reason: 'no_access' });
    await expect(getMoneyTiles(db, { orgId: 'nope', userId: seed!.owner })).resolves.toEqual({ available: false, reason: 'error' });
    await expect(getCustomerBalance(db, { orgId: seed!.orgId, userId: seed!.owner }, {})).resolves.toEqual({ available: false, reason: 'not_linked' });
  });

  it('tiles hide AP from a person without ap:read', async () => {
    const owner = await getMoneyTiles(db, { orgId: seed!.orgId, userId: seed!.owner });
    const submitter = await getMoneyTiles(db, { orgId: seed!.orgId, userId: seed!.submitter });
    expect(owner.available && owner.seesAp && owner.billsDueSoonCents !== null).toBe(true);
    expect(submitter.available && !submitter.seesAp && submitter.billsDueSoonCents === null && submitter.owedToYouCents === null).toBe(true);
    const attention = await getAttentionCount(db, { orgId: seed!.orgId, userId: seed!.owner });
    expect(attention.available && attention.total === attention.approvals + attention.promisesMissed + attention.syncProblems).toBe(true);
    const signals = await getSetupSignals(db, seed!.orgId);
    expect(signals && signals.sentInvoices > 0).toBe(true);
  });

  it('the Pulse feed carries sent documents only and never a labor account', async () => {
    const feed = await feedForPulse(db, seed!.orgId, { from: '2000-01-01', to: '2100-12-31' });
    expect(feed).not.toBeNull();
    const { rows } = await pool.query<{ id: string }>(
      `select l.id from ledger.invoice_lines l join ledger.invoices i on i.id = l.invoice_id
        where l.org_id = $1 and (i.status in ('draft', 'void') or i.is_sample)`,
      [seed!.orgId],
    );
    const refs = new Set(feed!.map((row) => row.ref));
    for (const row of rows) expect(refs.has(`ledger:line:${row.id}`)).toBe(false);
    expect(feed!.filter((row) => row.kind === 'cost').every((row) => row.category !== null)).toBe(true);
    await expect(feedForPulse(db, seed!.orgId, { from: 'yesterday', to: '2100-12-31' })).resolves.toBeNull();
  });

  it('events fold into one pending row and roll back with the caller', async () => {
    await expect(
      db.transaction(async (tx) => {
        expect(await emitLedgerEvent(tx, { orgId: seed!.orgId, kind: 'wms_bill_sent', targetId: 'bridge-test-bill', payload: { n: 1 } })).toBe(true);
        expect(await emitLedgerEvent(tx, { orgId: seed!.orgId, kind: 'wms_bill_sent', targetId: 'bridge-test-bill', payload: { n: 2 } })).toBe(true);
        const result = await tx.execute(
          sql`select count(*)::int as n, max(payload ->> 'n') as last from ledger.bridge_events where org_id = ${seed!.orgId}::uuid and target_id = 'bridge-test-bill' and processed_at is null`,
        );
        const row = (result as unknown as { rows: { n: number; last: string }[] }).rows[0];
        expect(row).toEqual({ n: 1, last: '2' });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await emitLedgerEvent(db, { orgId: seed!.orgId, kind: 'not_a_kind' as never, targetId: 'x' })).toBe(false);
  });
});

describe('a database without Ledger', () => {
  it('answers not installed and never throws', async () => {
    const bare = new pg.Pool({ connectionString: url.replace(/\/[^/?]+(\?|$)/, '/postgres$1'), max: 1, connectionTimeoutMillis: 1500 });
    const bareDb = drizzle(bare) as unknown as BridgeExecutor;
    try {
      const probe = await bare.query<{ ok: boolean }>("select to_regclass('ledger.invoices') is null as ok").catch(() => null);
      if (!probe?.rows[0]?.ok) return;
      resetLedgerAvailability(bareDb);
      const who = { orgId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002' };
      await expect(getMoneyTiles(bareDb, who)).resolves.toEqual({ available: false, reason: 'not_installed' });
      await expect(getSetupSignals(bareDb, who.orgId)).resolves.toBeNull();
      await expect(feedForPulse(bareDb, who.orgId, { from: '2026-01-01', to: '2026-12-31' })).resolves.toBeNull();
      await expect(emitLedgerEvent(bareDb, { orgId: who.orgId, kind: 'wms_bill_sent', targetId: 'b' })).resolves.toBe(false);
    } finally {
      resetLedgerAvailability(bareDb);
      await bare.end();
    }
  });
});

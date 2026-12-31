/**
 * The money reads, the Pulse feed and the event writer against a seeded database (DATABASE_URL).
 * Skipped when the database, the ledger schema or the kitstak seed is not there. Writes happen only
 * inside a transaction that is rolled back.
 *
 * Proves: a balance equals open invoices less open credits less unapplied money, worked out here
 * from the rows; a person without `money:read` gets counts and no amounts; a stranger and a bad id
 * get `{ available: false }`; the feed carries only sent documents and never a labor account; an
 * event folds into one pending row; WMS learns which of its bills Ledger holds (a live draft or
 * invoice, this org only, whoever asks); and a database without Ledger answers not installed.
 */
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
  acceptedPricing,
  emitLedgerEvent,
  feedForPulse,
  getAttentionCount,
  getCustomerBalance,
  getCustomerBalances,
  getMoneyTiles,
  getOverheadSummary,
  getSetupSignals,
  listOpenInvoices,
  resetLedgerAvailability,
  wmsBillsInLedger,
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
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('ledger.invoices') is not null as ok",
    );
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
    return {
      orgId: person.org_id,
      owner: person.owner,
      submitter: person.submitter,
      customerId: row.customer_id,
      expectedBalance: row.expected,
      openCount: row.open_count,
    };
  } catch {
    return null;
  }
}

const seed = await findSeed();

afterAll(async () => {
  await pool.end();
});

describe.skipIf(!seed)('ledger bridge money reads on the seeded database', () => {
  it('binds quote pricing to an accepted unexpired estimate, customer, exact cents and authorized reader', async () => {
    const { orgId, owner, customerId, submitter } = seed!;
    const who = { orgId, userId: owner };
    const proposal = {
      number: 'QA-' + crypto.randomUUID(),
      currency: 'USD',
      customerId,
      totalCents: BigInt(57250),
    };
    await expect(
      db.transaction(async (tx) => {
        const id = crypto.randomUUID();
        await tx.execute(sql`insert into ledger.estimates(id,org_id,number,status,customer_id,issue_date,total_cents,subtotal_cents)
       values(${id},${orgId},${proposal.number},'accepted',${customerId},current_date-2,57250,57250)`);
        for (const [position, description] of ['Second', 'First'].entries())
          await tx.execute(sql`insert into ledger.estimate_lines(org_id,estimate_id,position,description,quantity,unit_price,amount_cents,tax_cents,account_id)
         values(${orgId},${id},${1 - position},${description},2,143.125,28625,0,(select id from ledger.accounts where org_id=${orgId} limit 1))`);
        const line = { quantity: '2.000', unitPrice: '143.1250', amountCents: '28625', taxCents: '0' };
        expect(await acceptedPricing(tx, who, proposal)).toEqual({
          id,
          lines: [
            { description: 'First', ...line },
            { description: 'Second', ...line },
          ],
        });
        for (const change of [
          { currency: 'CAD' },
          { totalCents: BigInt(57251) },
          { customerId: crypto.randomUUID() },
        ]) {
          expect(await acceptedPricing(tx, who, { ...proposal, ...change })).toBeNull();
        }
        expect(await acceptedPricing(tx, { orgId, userId: submitter }, proposal)).toBeNull();
        expect(await acceptedPricing(tx, { ...who, orgId: crypto.randomUUID() }, proposal)).toBeNull();
        await tx.execute(sql`update ledger.estimates set expires_on=current_date-1 where id=${id}`);
        expect(await acceptedPricing(tx, who, proposal)).toBeNull();
        await tx.execute(sql`update ledger.estimates set expires_on=null,status='sent' where id=${id}`);
        expect(await acceptedPricing(tx, who, proposal)).toBeNull();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
  });

  it('a balance is open invoices less open credits less unapplied money', async () => {
    const balance = await getCustomerBalance(
      db,
      { orgId: seed!.orgId, userId: seed!.owner },
      { coreCustomerId: seed!.customerId },
    );
    expect(balance.available).toBe(true);
    if (!balance.available) return;
    expect(balance.moneyHidden).toBe(false);
    expect(balance.balanceCents).toBe(seed!.expectedBalance);
    expect(balance.openCount).toBe(seed!.openCount);
    expect(balance.oldestOpen?.number).toMatch(/\S/);
  });

  it('a person without money:read sees counts and no amounts', async () => {
    const balance = await getCustomerBalance(
      db,
      { orgId: seed!.orgId, userId: seed!.submitter },
      { coreCustomerId: seed!.customerId },
    );
    expect(balance.available).toBe(true);
    if (!balance.available) return;
    expect(balance.moneyHidden).toBe(true);
    expect(balance.balanceCents).toBeNull();
    expect(balance.pastDueCents).toBeNull();
    expect(balance.openCount).toBe(seed!.openCount);
    const list = await listOpenInvoices(
      db,
      { orgId: seed!.orgId, userId: seed!.submitter },
      { coreCustomerId: seed!.customerId },
    );
    expect(
      list.available &&
        list.invoices.every((invoice) => invoice.totalCents === null && invoice.balanceCents === null),
    ).toBe(true);
  });

  it('the batch read agrees with the single read', async () => {
    const one = await getCustomerBalance(
      db,
      { orgId: seed!.orgId, userId: seed!.owner },
      { coreCustomerId: seed!.customerId },
    );
    const many = await getCustomerBalances(
      db,
      { orgId: seed!.orgId, userId: seed!.owner },
      { coreCustomerIds: [seed!.customerId, 'not-a-uuid'] },
    );
    expect(many.available && many.byCustomer[seed!.customerId]).toEqual(one);
  });

  it('a stranger and a bad id get no answer, never an error', async () => {
    const stranger = { orgId: seed!.orgId, userId: '00000000-0000-4000-8000-000000000000' };
    await expect(getCustomerBalance(db, stranger, { coreCustomerId: seed!.customerId })).resolves.toEqual({
      available: false,
      reason: 'no_access',
    });
    await expect(getMoneyTiles(db, { orgId: 'nope', userId: seed!.owner })).resolves.toEqual({
      available: false,
      reason: 'error',
    });
    await expect(getCustomerBalance(db, { orgId: seed!.orgId, userId: seed!.owner }, {})).resolves.toEqual({
      available: false,
      reason: 'not_linked',
    });
  });

  it('tiles hide AP from a person without ap:read', async () => {
    const owner = await getMoneyTiles(db, { orgId: seed!.orgId, userId: seed!.owner });
    const submitter = await getMoneyTiles(db, { orgId: seed!.orgId, userId: seed!.submitter });
    expect(owner.available && owner.seesAp && owner.billsDueSoonCents !== null).toBe(true);
    expect(
      submitter.available &&
        !submitter.seesAp &&
        submitter.billsDueSoonCents === null &&
        submitter.owedToYouCents === null,
    ).toBe(true);
    const attention = await getAttentionCount(db, { orgId: seed!.orgId, userId: seed!.owner });
    expect(
      attention.available &&
        attention.total === attention.approvals + attention.promisesMissed + attention.syncProblems,
    ).toBe(true);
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

  it('the Pulse feed carries posted payroll lines on company category accounts only', async () => {
    const feed = await feedForPulse(db, seed!.orgId, { from: '2000-01-01', to: '2100-12-31' });
    const { rows } = await pool.query<{ id: string; amount: string }>(
      `select l.id, (l.debit_cents - l.credit_cents)::text as amount
         from ledger.journal_lines l join ledger.journal_entries e on e.id = l.entry_id join ledger.accounts a on a.id = l.account_id
        where l.org_id = $1 and e.source_type = 'payroll' and not e.is_sample and e.reverses_entry_id is null
          and not exists (select 1 from ledger.journal_entries r where r.reverses_entry_id = e.id)
          and a.type = 'expense' and a.pulse_cost_category in ('rent', 'utilities', 'equipment', 'salaried_staff', 'insurance', 'other')
          and l.debit_cents <> l.credit_cents`,
      [seed!.orgId],
    );
    const payroll = feed!.filter((row) => row.ref.startsWith('ledger:journal-line:'));
    expect(payroll.map((row) => row.ref).sort()).toEqual(
      rows.map((row) => `ledger:journal-line:${row.id}`).sort(),
    );
    for (const row of payroll)
      expect(row).toMatchObject({ kind: 'cost', scope: 'company', jobId: null, clientCustomerId: null });
  });

  it('the overhead summary adds up company category expense lines, and hides amounts without money:read', async () => {
    // About three years back to a month ahead: the longest range the summary answers.
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const range = { from: day(-1150), to: day(30) };
    const { rows } = await pool.query<{ category: string; cents: string }>(
      `select a.pulse_cost_category as category, sum(l.debit_cents - l.credit_cents)::text as cents
         from ledger.journal_lines l join ledger.journal_entries e on e.id = l.entry_id join ledger.accounts a on a.id = l.account_id
        where l.org_id = $1 and not e.is_sample and a.type = 'expense'
          and a.pulse_cost_category in ('rent', 'utilities', 'equipment', 'salaried_staff', 'insurance', 'other')
          and l.entry_date between $2::date and $3::date
        group by a.pulse_cost_category`,
      [seed!.orgId, range.from, range.to],
    );
    const expected = new Map(rows.map((row) => [row.category, Number(row.cents)]));
    const owner = await getOverheadSummary(db, { orgId: seed!.orgId, userId: seed!.owner }, range);
    expect(owner).toMatchObject({
      available: true,
      moneyHidden: false,
      path: '/reports/overhead',
      from: range.from,
      to: range.to,
    });
    if (!owner.available) return;
    expect(owner.byCategory.map((row) => row.category)).toEqual([
      'rent',
      'utilities',
      'equipment',
      'salaried_staff',
      'insurance',
      'other',
    ]);
    for (const row of owner.byCategory) expect(row.cents).toBe(expected.get(row.category) ?? 0);
    expect(owner.totalCents).toBe([...expected.values()].reduce((sum, cents) => sum + cents, 0));
    const submitter = await getOverheadSummary(db, { orgId: seed!.orgId, userId: seed!.submitter }, range);
    expect(submitter).toMatchObject({ available: true, moneyHidden: true, totalCents: null });
    expect(submitter.available && submitter.byCategory.every((row) => row.cents === null)).toBe(true);
    await expect(
      getOverheadSummary(
        db,
        { orgId: seed!.orgId, userId: seed!.owner },
        { from: '2026-12-31', to: '2026-01-01' },
      ),
    ).resolves.toEqual({ available: false, reason: 'error' });
    await expect(
      getOverheadSummary(
        db,
        { orgId: seed!.orgId, userId: seed!.owner },
        { from: 'last month', to: '2026-01-01' },
      ),
    ).resolves.toEqual({ available: false, reason: 'error' });
    await expect(
      getOverheadSummary(
        db,
        { orgId: seed!.orgId, userId: seed!.owner },
        { from: '2000-01-01', to: '2100-12-31' },
      ),
    ).resolves.toEqual({ available: false, reason: 'error' });
    await expect(
      getOverheadSummary(db, { orgId: seed!.orgId, userId: '00000000-0000-4000-8000-000000000000' }, range),
    ).resolves.toEqual({ available: false, reason: 'no_access' });
  });

  it('events fold into one pending row and roll back with the caller', async () => {
    await expect(
      db.transaction(async (tx) => {
        expect(
          await emitLedgerEvent(tx, {
            orgId: seed!.orgId,
            kind: 'wms_bill_sent',
            targetId: 'bridge-test-bill',
            payload: { n: 1 },
          }),
        ).toBe(true);
        expect(
          await emitLedgerEvent(tx, {
            orgId: seed!.orgId,
            kind: 'wms_bill_sent',
            targetId: 'bridge-test-bill',
            payload: { n: 2 },
          }),
        ).toBe(true);
        const result = await tx.execute(
          sql`select count(*)::int as n, max(payload ->> 'n') as last from ledger.bridge_events where org_id = ${seed!.orgId}::uuid and target_id = 'bridge-test-bill' and processed_at is null`,
        );
        const row = (result as unknown as { rows: { n: number; last: string }[] }).rows[0];
        expect(row).toEqual({ n: 1, last: '2' });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(
      await emitLedgerEvent(db, { orgId: seed!.orgId, kind: 'not_a_kind' as never, targetId: 'x' }),
    ).toBe(false);
  });
  it('a later note keeps the earlier changes and makes a claimed row run again (F-119)', async () => {
    const target = 'bridge-test-changed-bill';
    await expect(
      db.transaction(async (tx) => {
        const note = (change: string) =>
          emitLedgerEvent(tx, {
            orgId: seed!.orgId,
            kind: 'wms_bill_changed',
            targetId: target,
            payload: { billNumber: 'B-1', change, changes: [{ change, at: '2026-12-10T00:00:00.000Z' }] },
          });
        expect(await note('moved_to_draft')).toBe(true);
        // Ledger claims the row, as its tick does.
        await tx.execute(
          sql`update ledger.bridge_events set claimed_until = now() + interval '2 minutes', attempts = attempts + 1
               where org_id = ${seed!.orgId}::uuid and target_id = ${target} and processed_at is null`,
        );
        expect(await note('recalculated')).toBe(true);
        expect(await note('approved')).toBe(true);
        const result = await tx.execute(
          sql`select count(*)::int as n, max(attempts) as attempts, bool_and(claimed_until is not null) as claimed,
                     (select jsonb_agg(c ->> 'change') from ledger.bridge_events e, jsonb_array_elements(e.payload -> 'changes') c
                       where e.org_id = ${seed!.orgId}::uuid and e.target_id = ${target} and e.processed_at is null) as changes,
                     max(payload ->> 'change') as last
                from ledger.bridge_events where org_id = ${seed!.orgId}::uuid and target_id = ${target} and processed_at is null`,
        );
        const row = (result as unknown as { rows: Record<string, unknown>[] }).rows[0];
        // One pending row, every change in order, latest payload on top, and `attempts` back to 0 so
        // the claim that started before the later notes cannot mark it processed.
        expect(row).toEqual({
          n: 1,
          attempts: 0,
          claimed: true,
          changes: ['moved_to_draft', 'recalculated', 'approved'],
          last: 'approved',
        });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
  });

  it('tells WMS which bills Ledger holds: a live draft or invoice of this org only (F-125)', async () => {
    const held = '5f0c2a8e-1b7d-4c39-9a51-6e2d8b4f7a10';
    const free = '5f0c2a8e-1b7d-4c39-9a51-6e2d8b4f7a11';
    await expect(
      db.transaction(async (tx) => {
        const drafts = await tx.execute(
          sql`select id::text as id from ledger.invoices where org_id = ${seed!.orgId}::uuid and kind = 'invoice' and status = 'draft' and deleted_at is null limit 1`,
        );
        const draft = (drafts as unknown as { rows: { id: string }[] }).rows[0];
        expect(draft, 'the seed has a draft invoice').toBeDefined();
        await tx.execute(
          sql`update ledger.invoices set source = 'wms', source_ref = ${`wms:bill:${held}`} where id = ${draft!.id}::uuid`,
        );
        expect(await wmsBillsInLedger(tx, seed!.orgId, [held, free.toUpperCase(), 'not-a-bill'])).toEqual({
          available: true,
          held: { [held]: { draft: true } },
        });
        // Another organization does not see it, and a deleted draft holds nothing.
        expect(await wmsBillsInLedger(tx, '00000000-0000-4000-8000-000000000001', [held])).toEqual({
          available: true,
          held: {},
        });
        await tx.execute(sql`update ledger.invoices set deleted_at = now() where id = ${draft!.id}::uuid`);
        expect(await wmsBillsInLedger(tx, seed!.orgId, [held])).toEqual({ available: true, held: {} });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
  });
});

describe('a database without Ledger', () => {
  it('answers not installed and never throws', async () => {
    const bare = new pg.Pool({
      connectionString: url.replace(/\/[^/?]+(\?|$)/, '/postgres$1'),
      max: 1,
      connectionTimeoutMillis: 1500,
    });
    const bareDb = drizzle(bare) as unknown as BridgeExecutor;
    try {
      const probe = await bare
        .query<{ ok: boolean }>("select to_regclass('ledger.invoices') is null as ok")
        .catch(() => null);
      if (!probe?.rows[0]?.ok) return;
      resetLedgerAvailability(bareDb);
      const who = {
        orgId: '00000000-0000-4000-8000-000000000001',
        userId: '00000000-0000-4000-8000-000000000002',
      };
      await expect(getMoneyTiles(bareDb, who)).resolves.toEqual({
        available: false,
        reason: 'not_installed',
      });
      await expect(getSetupSignals(bareDb, who.orgId)).resolves.toBeNull();
      await expect(
        feedForPulse(bareDb, who.orgId, { from: '2026-01-01', to: '2026-12-31' }),
      ).resolves.toBeNull();
      await expect(
        emitLedgerEvent(bareDb, { orgId: who.orgId, kind: 'wms_bill_sent', targetId: 'b' }),
      ).resolves.toBe(false);
      await expect(wmsBillsInLedger(bareDb, who.orgId, [who.userId])).resolves.toEqual({
        available: false,
        reason: 'not_installed',
      });
    } finally {
      resetLedgerAvailability(bareDb);
      await bare.end();
    }
  });
});

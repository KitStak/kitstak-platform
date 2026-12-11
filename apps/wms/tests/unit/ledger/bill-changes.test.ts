/**
 * F-119: every change to a WMS bill that KitStak Ledger may hold leaves a `wms_bill_changed` note
 * for Ledger, in the same transaction as the change: approved, moved back to Draft, recalculated in
 * place, renumbered in Edit Info, canceled, deleted. Notes that land on one pending row keep every
 * change in order. A change that rolls back leaves no note. An organization whose Ledger is view only or lapsed still gets the
 * note (Ledger takes it in once it is back), and one that never had Ledger gets none.
 *
 * Ledger is not in this test database, so the test makes the three Ledger tables the bridge looks
 * for (`ledger.invoices` and `ledger.member_roles` for "installed", `ledger.bridge_events` with its
 * pending key) and uses the real @kitstak/ledger-bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { clearEntitlementsCache, setEntitlement, type EntitlementsDb } from '@kitstak/entitlements';
import * as schema from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import {
  approveReports,
  calculateContracts,
  cancelReports,
  deleteReports,
  loadReport,
  normalizeBillingReports,
  updateReportInfo,
} from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { warehouseOrgId } from '@/server/auth/credentials';
import { createWorld, type World } from '../foundation/domain/fixtures';

const NOW = new Date('2026-11-06T12:00:00.000Z');

interface Note {
  org_id: string;
  target_id: string;
  kind: string;
  attempts: number;
  payload: { billNumber?: string; change?: string; changes?: { change: string }[] };
}

describe('WMS bill changes reach Ledger (F-119)', () => {
  let w: World;
  let auth: AuthContext;
  const actor = () => ({ userId: w.userId, source: 'Web' });

  const notes = async (billId?: string): Promise<Note[]> =>
    (
      await w.t.pg.query<Note>(
        `select org_id::text, target_id, kind, attempts, payload from ledger.bridge_events
          where processed_at is null ${billId ? 'and target_id = $1' : ''} order by created_at`,
        billId ? [billId] : [],
      )
    ).rows;
  const changesOf = (note: Note | undefined) => (note?.payload.changes ?? []).map((entry) => entry.change);

  /** One calculated bill for October on its own contract; approved unless asked not to. */
  async function makeBill(approve: boolean): Promise<{ id: string; number: string; contractId: string }> {
    const contract = await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: `Ledger ${Math.random()}`,
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-10-01',
        frequency: 'Monthly',
      }),
    );
    await createFee(
      w.db,
      auth,
      actor(),
      contract.id,
      feeSchema.parse({
        ...FEE_DEFAULTS,
        name: 'Account',
        operationType: 'Recurring',
        feeBy: 'Recurring',
        chargeBy: 'Recurring',
        tiers: [{ fromQty: 1, toQty: null, rate: 50 }],
      }),
    );
    const report = (
      await calculateContracts(w.db, auth, actor(), { ids: [contract.id], mode: 'lastClosed' }, NOW)
    ).reports[0]!;
    if (approve) {
      const approved = await approveReports(w.db, auth, actor(), [report.reportId], { now: NOW });
      expect(approved.failed).toEqual([]);
    }
    return { id: report.reportId, number: report.billNumber, contractId: contract.id };
  }

  const moveTo = async (id: string, billStatus: 'Draft' | 'Approved' | 'Canceled', db: AppDb = w.db) => {
    const row = await loadReport(db, auth, id);
    return await updateReportInfo(db, auth, actor(), id, {
      billNumber: row.billNumber,
      billStatus,
      version: row.version,
      allowOpenPeriod: true,
    });
  };

  beforeEach(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    w = await createWorld();
    await w.t.pg.exec(`
      drop schema if exists ledger cascade;
      create schema ledger;
      create table ledger.invoices (id uuid primary key);
      create table ledger.member_roles (id uuid primary key);
      create table ledger.bridge_events (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null,
        kind text not null,
        target_id text not null,
        payload jsonb not null default '{}'::jsonb,
        claimed_at timestamptz,
        claimed_until timestamptz,
        attempts int not null default 0,
        last_error text,
        parked_at timestamptz,
        processed_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create unique index bridge_events_pending_key on ledger.bridge_events (org_id, kind, target_id) where processed_at is null;
    `);
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    // The pooled test database is reused by other files: leave no Ledger tables behind.
    await w.t.pg.exec('drop schema if exists ledger cascade; drop schema if exists ledger_away cascade');
    await w.close();
  });

  it('approve, back to Draft, recalculate and approve again each tell Ledger, in order', async () => {
    const bill = await makeBill(true);
    const [approved] = await notes(bill.id);
    expect(approved).toMatchObject({
      kind: 'wms_bill_changed',
      target_id: bill.id,
      payload: { billNumber: bill.number, change: 'approved' },
    });
    expect(approved!.org_id).toMatch(/^[0-9a-f-]{36}$/);

    await moveTo(bill.id, 'Draft');
    const recalc = await calculateContracts(
      w.db,
      auth,
      actor(),
      { ids: [bill.contractId], mode: 'lastClosed', replaceDrafts: true },
      NOW,
    );
    expect(recalc.failed).toEqual([]);
    expect(recalc.reports[0]!.reportId).toBe(bill.id);
    await moveTo(bill.id, 'Approved');

    // One pending row for the bill (Ledger has not taken it in yet) carrying every change in order.
    const pending = await notes(bill.id);
    expect(pending).toHaveLength(1);
    expect(changesOf(pending[0])).toEqual(['approved', 'moved_to_draft', 'recalculated', 'approved']);
    expect(pending[0]!.payload).toMatchObject({ billNumber: bill.number, change: 'approved' });
  });

  it('a new bill number in Edit Info tells Ledger, alone or with a new status', async () => {
    const bill = await makeBill(true);
    const rename = async (billNumber: string, billStatus: 'Draft' | 'Approved') => {
      const row = await loadReport(w.db, auth, bill.id);
      await updateReportInfo(w.db, auth, actor(), bill.id, {
        billNumber,
        billStatus,
        version: row.version,
        allowOpenPeriod: true,
      });
    };

    // The number alone: Ledger may show the old one on an invoice.
    await rename(`${bill.number}-A`, 'Approved');
    let [pending] = await notes(bill.id);
    expect(changesOf(pending)).toEqual(['approved', 'renumbered']);
    expect(pending!.payload).toMatchObject({ billNumber: `${bill.number}-A`, change: 'renumbered' });

    // The number and the status in one edit: both changes, the new number.
    await rename(`${bill.number}-B`, 'Draft');
    [pending] = await notes(bill.id);
    expect(changesOf(pending)).toEqual(['approved', 'renumbered', 'renumbered', 'moved_to_draft']);
    expect(pending!.payload).toMatchObject({ billNumber: `${bill.number}-B`, change: 'moved_to_draft' });

    // Saving Edit Info with nothing changed tells Ledger nothing.
    await rename(`${bill.number}-B`, 'Draft');
    expect(changesOf((await notes(bill.id))[0])).toHaveLength(4);
  });

  it('a change after Ledger took the last note in leaves a new note', async () => {
    const bill = await makeBill(true);
    await w.t.pg.query(`update ledger.bridge_events set processed_at = now() where target_id = $1`, [
      bill.id,
    ]);
    await moveTo(bill.id, 'Draft');
    const pending = await notes(bill.id);
    expect(pending).toHaveLength(1);
    expect(changesOf(pending[0])).toEqual(['moved_to_draft']);
  });

  it('cancel and delete tell Ledger, with the bill number of a bill that is gone', async () => {
    const canceled = await makeBill(true);
    expect((await cancelReports(w.db, auth, actor(), [canceled.id])).failed).toEqual([]);
    expect(changesOf((await notes(canceled.id))[0])).toEqual(['approved', 'canceled']);

    const demoted = await makeBill(true);
    await moveTo(demoted.id, 'Draft');
    expect((await deleteReports(w.db, auth, actor(), [demoted.id])).failed).toEqual([]);
    const [gone] = await notes(demoted.id);
    expect(changesOf(gone)).toEqual(['approved', 'moved_to_draft', 'deleted']);
    expect(gone!.payload).toMatchObject({ billNumber: demoted.number, change: 'deleted' });
  });

  it('the scheduler clean up tells Ledger about each Draft it cancels', async () => {
    const bill = await makeBill(false);
    const [row] = await w.db
      .select()
      .from(schema.billingReports)
      .where(eq(schema.billingReports.id, bill.id));
    const { id: _id, ...copy } = row!;
    void _id;
    // Overlapping drafts predate the period guard: its triggers are off while they are made.
    await w.t.pg.exec(
      'ALTER TABLE billing_reports DISABLE TRIGGER billing_reports_period_guard_ins; ALTER TABLE billing_reports DISABLE TRIGGER billing_reports_period_guard_upd;',
    );
    try {
      await w.db
        .insert(schema.billingReports)
        .values({ ...copy, billNumber: '2611100000000002', calculatedAt: '2026-11-01T00:00:00.000Z' });
    } finally {
      await w.t.pg.exec(
        'ALTER TABLE billing_reports ENABLE TRIGGER billing_reports_period_guard_ins; ALTER TABLE billing_reports ENABLE TRIGGER billing_reports_period_guard_upd;',
      );
    }
    const older = (await w.db.select().from(schema.billingReports)).find(
      (x) => x.billNumber === '2611100000000002',
    )!;
    expect(await normalizeBillingReports(w.db, NOW)).toMatchObject({ canceled: 1 });
    expect(await notes(bill.id)).toHaveLength(0);
    const [canceled] = await notes(older.id);
    expect(canceled).toMatchObject({ payload: { billNumber: '2611100000000002', change: 'canceled' } });
    expect(changesOf(canceled)).toEqual(['canceled']);
  });

  it('a change that rolls back leaves no note', async () => {
    const bill = await makeBill(false);
    await expect(
      w.db.transaction(async (tx) => {
        await moveTo(bill.id, 'Approved', tx as unknown as AppDb);
        // The note is written inside the change's own transaction...
        const inside = await tx.execute(
          sql`select count(*)::int as n from ledger.bridge_events where target_id = ${bill.id}`,
        );
        expect((inside as unknown as { rows: { n: number }[] }).rows[0]!.n).toBe(1);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    // ...so it goes with it.
    expect(await notes(bill.id)).toHaveLength(0);
    expect((await loadReport(w.db, auth, bill.id)).billStatus).toBe('Draft');
  });

  it('without Ledger in the plan nothing is queued and the change still goes through', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    const bill = await makeBill(true);
    await moveTo(bill.id, 'Draft');
    expect(await notes()).toHaveLength(0);
    expect((await loadReport(w.db, auth, bill.id)).billStatus).toBe('Draft');
    // With Ledger in the plan, the next change of the same bill is queued.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    await moveTo(bill.id, 'Approved');
    expect(changesOf((await notes(bill.id))[0])).toEqual(['approved']);
  });

  it('with Ledger view only, lapsed or canceled the change is still noted, so Ledger takes it in once it is back', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    const orgId = await warehouseOrgId(w.db);
    // The local core.entitlements of the WMS test database predates the ledger module: let it in here.
    const [check] = (
      await w.t.pg.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'entitlements_module_check'`,
      )
    ).rows;
    if (check) await w.t.pg.exec('alter table core.entitlements drop constraint entitlements_module_check');
    const ledgerIs = async (status: 'trialing' | 'past_due' | 'canceled', ended: boolean) => {
      await setEntitlement(w.db as unknown as EntitlementsDb, {
        orgId,
        module: 'ledger',
        status,
        source: status === 'canceled' ? 'manual' : 'trial',
        periodEnd: new Date(NOW.getTime() + (ended ? -60 : 60) * 24 * 60 * 60 * 1000),
        seats: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
      });
      clearEntitlementsCache();
    };
    try {
      // A trial that ended: Ledger is view only and takes nothing in, but the bill may be on its invoice.
      await ledgerIs('trialing', true);
      const bill = await makeBill(true);
      await moveTo(bill.id, 'Draft');
      expect(changesOf((await notes(bill.id))[0])).toEqual(['approved', 'moved_to_draft']);
      // Past due long ago (view only), then canceled by hand (locked): still noted, on the same pending row.
      await ledgerIs('past_due', true);
      await moveTo(bill.id, 'Approved');
      await ledgerIs('canceled', true);
      expect((await cancelReports(w.db, auth, actor(), [bill.id])).failed).toEqual([]);
      expect(changesOf((await notes(bill.id))[0])).toEqual([
        'approved',
        'moved_to_draft',
        'approved',
        'canceled',
      ]);
    } finally {
      await w.t.pg.query(`delete from core.entitlements where org_id = $1 and module = 'ledger'`, [orgId]);
      if (check)
        await w.t.pg.exec(
          `alter table core.entitlements add constraint entitlements_module_check ${check.def}`,
        );
      clearEntitlementsCache();
    }
  });

  it('without Ledger in the database nothing is queued and the change still goes through', async () => {
    await w.t.pg.exec('alter schema ledger rename to ledger_away');
    const bill = await makeBill(true);
    await moveTo(bill.id, 'Draft');
    expect((await loadReport(w.db, auth, bill.id)).billStatus).toBe('Draft');
    // Ledger installed: the next change of the same bill is queued, and nothing came before it.
    await w.t.pg.exec('alter schema ledger_away rename to ledger');
    await moveTo(bill.id, 'Approved');
    expect(changesOf((await notes(bill.id))[0])).toEqual(['approved']);
  });
});

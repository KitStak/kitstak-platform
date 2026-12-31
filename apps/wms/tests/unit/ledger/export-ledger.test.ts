/**
 * F-125 (owner review OR-75): a WMS bill is invoiced in one place only, and the first destination
 * wins. Export to accounting skips a bill KitStak Ledger already holds (a draft or an invoice made
 * from it), with a message naming Ledger, and counts it as skipped; a bill whose Ledger state cannot
 * be read is not exported (fail closed); an exported bill tells Ledger (`exported`) in the same
 * transaction. Without Ledger in the database the export works as before. Ledger's plan counts for a
 * draft only: with Ledger view only or locked (lapsed) nobody can delete or send the draft, so it does
 * not stop the export (Ledger removes it once it takes the export in), while a sent invoice stops it
 * in any plan with words that fit the plan.
 *
 * Ledger is not in this test database, so the test makes the Ledger tables the bridge reads
 * (`ledger.invoices`, `ledger.member_roles` for "installed", `ledger.bridge_events` with its pending
 * key) and uses the real @kitstak/ledger-bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache, setEntitlement, type EntitlementsDb } from '@kitstak/entitlements';
import type { AuthContext } from '@/server/auth/context';
import { warehouseOrgId } from '@/server/auth/credentials';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import {
  approveReports,
  calculateContracts,
  exportReportsToIntegration,
  loadReport,
} from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { createWorld, type World } from '../foundation/domain/fixtures';
import { setupEventOutbox, dropEventOutbox } from './event-outbox';

const NOW = new Date('2026-11-06T12:00:00.000Z');

describe('Export to accounting skips a bill Ledger holds (F-125)', () => {
  let w: World;
  let auth: AuthContext;
  let orgId: string;
  const actor = () => ({ userId: w.userId, source: 'Web' });

  /** One approved bill for October on its own contract. */
  async function makeBill(): Promise<{ id: string; number: string }> {
    const contract = await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: `Export ${Math.random()}`,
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
    expect((await approveReports(w.db, auth, actor(), [report.reportId], { now: NOW })).failed).toEqual([]);
    return { id: report.reportId, number: report.billNumber };
  }

  /** Ledger drafts (or has sent) an invoice from the bill. */
  const holdInLedger = async (
    billId: string,
    status: 'draft' | 'sent' | 'void',
    number: string | null = null,
  ) =>
    await w.t.pg.query(
      `insert into ledger.invoices (org_id, source, source_ref, status, number) values ($1, 'wms', $2, $3, $4)`,
      [orgId, `wms:bill:${billId}`, status, number],
    );

  const exportedNotes = async (billId: string) =>
    (
      await w.t.pg.query<{ n: number }>(
        `select count(*)::int as n from core.event_outbox e
           join core.event_deliveries d on (d.org_id,d.event_id)=(e.org_id,e.id)
          where e.entity_id = $1 and e.org_id = $2 and d.consumer = 'ledger' and e.kind = 'warehouse_bill.exported.v1'
            and e.source = 'wms' and d.processed_at is null and d.parked_at is null
            and e.body#>>'{payload,change}' = 'exported' and e.body#>>'{payload,billId}' = $1`,
        [billId, orgId],
      )
    ).rows[0]!.n;

  beforeEach(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    w = await createWorld();
    await setupEventOutbox(w.t.pg);
    await w.t.pg.exec(`
      drop schema if exists ledger cascade;
      create schema ledger;
      create table ledger.invoices (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null,
        source text,
        source_ref text,
        number text,
        status text not null,
        deleted_at timestamptz,
        created_at timestamptz not null default now()
      );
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
    orgId = await warehouseOrgId(w.db);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    // The pooled test database is reused by other files: leave no Ledger tables behind.
    await w.t.pg.exec('drop schema if exists ledger cascade; drop schema if exists ledger_away cascade');
    await dropEventOutbox(w.t.pg);
    await w.close();
  });

  it('a bill on a Ledger draft is not exported, and says so naming Ledger', async () => {
    const bill = await makeBill();
    await holdInLedger(bill.id, 'draft');
    const result = await exportReportsToIntegration(w.db, auth, actor(), [bill.id]);
    expect(result).toEqual({
      succeeded: [],
      failed: [],
      skipped: [
        {
          id: bill.id,
          message: `Bill ${bill.number} is already on a Ledger draft invoice, so it was not exported. Delete the Ledger draft first, or ask someone with Ledger access.`,
        },
      ],
    });
    expect((await loadReport(w.db, auth, bill.id)).exportedToIntegration).toBe(false);
    expect(await exportedNotes(bill.id)).toBe(0);

    // Once the Ledger draft is deleted, the bill exports and Ledger hears about it.
    await w.t.pg.query(`update ledger.invoices set deleted_at = now()`);
    expect((await exportReportsToIntegration(w.db, auth, actor(), [bill.id])).succeeded).toEqual([bill.id]);
    expect((await loadReport(w.db, auth, bill.id)).exportedToIntegration).toBe(true);
    expect(await exportedNotes(bill.id)).toBe(1);
  });

  it('bulk export exports the free bills, skips the ones Ledger holds and counts them', async () => {
    const free = await makeBill();
    const drafted = await makeBill();
    const invoiced = await makeBill();
    const voided = await makeBill();
    await holdInLedger(drafted.id, 'draft');
    await holdInLedger(invoiced.id, 'sent', 'INV-1042');
    await holdInLedger(voided.id, 'void', 'INV-1043');
    const result = await exportReportsToIntegration(w.db, auth, actor(), [
      free.id,
      drafted.id,
      invoiced.id,
      voided.id,
    ]);
    expect([...result.succeeded].sort()).toEqual([free.id, voided.id].sort());
    expect(result.failed).toEqual([]);
    expect(result.skipped.map((x) => x.id)).toEqual([drafted.id, invoiced.id]);
    expect(result.skipped[1]!.message).toBe(
      `Bill ${invoiced.number} is already invoiced in Ledger, so it was not exported. A bill is invoiced in one place only.`,
    );
    for (const id of [drafted.id, invoiced.id])
      expect((await loadReport(w.db, auth, id)).exportedToIntegration).toBe(false);
    for (const id of [free.id, voided.id])
      expect((await loadReport(w.db, auth, id)).exportedToIntegration).toBe(true);
  });

  it("Ledger's plan: a draft stops the export only in full access, a sent invoice in any plan", async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    // The local core.entitlements of the WMS test database predates the ledger module: let it in here.
    const [check] = (
      await w.t.pg.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'entitlements_module_check'`,
      )
    ).rows;
    if (check) await w.t.pg.exec('alter table core.entitlements drop constraint entitlements_module_check');
    const plans = [
      { name: 'full', status: 'active', source: 'stripe', ended: false },
      { name: 'view only (trial over)', status: 'trialing', source: 'trial', ended: true },
      { name: 'lapsed (canceled by hand)', status: 'canceled', source: 'manual', ended: true },
    ] as const;
    try {
      for (const plan of plans) {
        await setEntitlement(w.db as unknown as EntitlementsDb, {
          orgId,
          module: 'ledger',
          status: plan.status,
          source: plan.source,
          periodEnd: new Date(Date.now() + (plan.ended ? -60 : 60) * 24 * 60 * 60 * 1000),
          seats: null,
          stripeSubscriptionId: null,
          stripePriceId: null,
        });
        clearEntitlementsCache();
        const drafted = await makeBill();
        const invoiced = await makeBill();
        await holdInLedger(drafted.id, 'draft');
        await holdInLedger(invoiced.id, 'sent', 'INV-2001');
        const result = await exportReportsToIntegration(w.db, auth, actor(), [drafted.id, invoiced.id]);
        expect(result.failed, plan.name).toEqual([]);
        if (plan.name === 'full') {
          expect(result.succeeded, plan.name).toEqual([]);
          expect(result.skipped.map((x) => x.id)).toEqual([drafted.id, invoiced.id]);
          expect(result.skipped[1]!.message).toBe(
            `Bill ${invoiced.number} is already invoiced in Ledger, so it was not exported. A bill is invoiced in one place only.`,
          );
          expect(await exportedNotes(drafted.id)).toBe(0);
        } else {
          // Nobody can delete or send that draft now: the bill exports, and Ledger hears of it.
          expect(result.succeeded, plan.name).toEqual([drafted.id]);
          expect((await loadReport(w.db, auth, drafted.id)).exportedToIntegration).toBe(true);
          expect(await exportedNotes(drafted.id)).toBe(1);
          expect(result.skipped).toEqual([
            {
              id: invoiced.id,
              message: `Bill ${invoiced.number} is already invoiced in Ledger, so it was not exported. A bill is invoiced in one place only. Ledger is ${plan.status === 'trialing' ? 'view only' : 'locked'} for this organization now, so that invoice cannot be changed there: collect it from Ledger, or put Ledger back on a full plan and void the invoice there before you export the bill.`,
            },
          ]);
        }
        expect((await loadReport(w.db, auth, invoiced.id)).exportedToIntegration).toBe(false);
      }
    } finally {
      await w.t.pg.query(`delete from core.entitlements where org_id = $1 and module = 'ledger'`, [orgId]);
      if (check)
        await w.t.pg.exec(
          `alter table core.entitlements add constraint entitlements_module_check ${check.def}`,
        );
      clearEntitlementsCache();
    }
  });

  it('another organization holding the same bill id does not stop the export', async () => {
    const bill = await makeBill();
    await w.t.pg.query(
      `insert into ledger.invoices (org_id, source, source_ref, status) values (gen_random_uuid(), 'wms', $1, 'draft')`,
      [`wms:bill:${bill.id}`],
    );
    expect((await exportReportsToIntegration(w.db, auth, actor(), [bill.id])).succeeded).toEqual([bill.id]);
  });

  it('a Ledger read that fails exports nothing and says to try again', async () => {
    const bill = await makeBill();
    await w.t.pg.exec('alter table ledger.invoices rename column source_ref to source_ref_away');
    const result = await exportReportsToIntegration(w.db, auth, actor(), [bill.id]);
    expect(result.succeeded).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.failed).toEqual([
      {
        id: bill.id,
        code: 'INVALID_STATE',
        message: `WMS could not check Ledger for bill ${bill.number} just now, so it was not exported. Try again in a minute.`,
      },
    ]);
    expect((await loadReport(w.db, auth, bill.id)).exportedToIntegration).toBe(false);
  });

  it('without Ledger in the database the export works as before', async () => {
    await w.t.pg.exec('alter schema ledger rename to ledger_away');
    const bill = await makeBill();
    expect(await exportReportsToIntegration(w.db, auth, actor(), [bill.id])).toEqual({
      succeeded: [bill.id],
      failed: [],
      skipped: [],
    });
    expect((await loadReport(w.db, auth, bill.id)).exportedToIntegration).toBe(true);
  });
});

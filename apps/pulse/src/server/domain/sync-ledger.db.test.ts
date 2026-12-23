/**
 * Ledger invoices as billed in Pulse (docs/ledger/SPEC.md 9.4): once Ledger has sent an invoice,
 * billing comes from Ledger, the WMS billed rows in open months go out, and billed per job equals
 * the Ledger invoice lines of that job, so a bill and its invoice never both count. A credit note
 * lowers billed; a line that leaves Ledger leaves Pulse; a closed month is left as it is; running
 * twice changes nothing; and a Ledger row cannot be edited by hand. The Ledger feed is replaced with
 * a fake in the bridge's shape (the bridge's own database test proves the feed against Ledger rows);
 * the Pulse side runs for real on a throwaway org. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PulseFeedRow } from '@kitstak/ledger-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const fake = vi.hoisted(() => ({
  rows: [] as PulseFeedRow[],
  sent: true,
  range: null as { from: string; to: string } | null,
}));

vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  feedForPulse: async (_db: unknown, _orgId: string, range: { from: string; to: string }) => {
    fake.range = range;
    return fake.rows;
  },
  ledgerHasSentInvoices: async () => fake.sent,
  ledgerAvailability: async () => ({ available: true }),
}));

const { createClient, createJob, saveRevenue, syncLedgerFeed } = await import('./test-exports');
const ready = await databaseReady();

const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const tally = () => ({
  created: 0,
  updated: 0,
  removed: 0,
  skipped: 0,
  skippedClosed: 0,
  wmsRemoved: 0,
  refused: [] as { ref: string; reason: string }[],
});

describe.skipIf(!ready)('Ledger invoices as billed in Pulse (SPEC 9.4)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let customerId: string;
  let jobA: string;
  let jobB: string;
  const recent = day(3);
  const closedDay = day(75);

  const line = (id: string, jobId: string | null, cents: number, date = recent): PulseFeedRow => ({
    kind: 'revenue',
    ref: `ledger:line:${id}`,
    jobId,
    clientCustomerId: customerId,
    entryDate: date,
    amountCents: String(cents),
    category: null,
    scope: jobId ? 'job' : 'client',
    label: 'Invoice line',
    serviceLabel: 'Storage',
    documentNumber: 'INV-1042',
  });

  const billedByJob = async () =>
    Object.fromEntries(
      (
        await org.query<{ job_id: string; billed: string }>(
          `select job_id, sum(amount_cents)::text as billed from pulse.revenue_entries
            where org_id = $1 and kind = 'invoice' and approved and deleted_at is null and job_id is not null group by job_id`,
          [org.orgId],
        )
      ).map((row) => [row.job_id, row.billed]),
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-ledger');
    owner = await org.member('owner', 'Ledger Owner');
    customerId = (
      await org.query<{ id: string }>(
        `insert into core.customers (org_id, name, code) values ($1, 'Apex Kits', 'APEX') returning id`,
        [org.orgId],
      )
    )[0]!.id;
    const client = await createClient(owner, { name: 'Apex Kits' });
    await org.query('update pulse.clients set core_customer_id = $1 where org_id = $2 and id = $3', [
      customerId,
      org.orgId,
      client.id,
    ]);
    jobA = (
      await createJob(owner, {
        name: 'Kit build',
        clientId: client.id,
        status: 'active',
        plannedUnits: '1000',
        unitPrice: '2.0000',
      })
    ).id;
    jobB = (
      await createJob(owner, {
        name: 'Storage',
        clientId: client.id,
        status: 'active',
        plannedUnits: '100',
        unitPrice: '1.0000',
      })
    ).id;
    // What WMS billing put in before Ledger: one bill on job A in an open month, one in a closed month.
    for (const [ref, date] of [
      ['wms:bill:open', recent],
      ['wms:bill:closed', closedDay],
    ] as const) {
      await saveRevenue(
        { ...owner, actorKind: 'integration' },
        {
          jobId: jobA,
          revenueDate: date,
          kind: 'invoice',
          amountCents: 50_000,
          approved: true,
          source: 'wms',
          sourceRef: ref,
          invoiceNumber: ref,
        },
      );
    }
    await org.query(
      `insert into pulse.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())`,
      [org.orgId, closedDay],
    );
  }, 90_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('moves billing to Ledger: billed per job equals the Ledger lines, the open WMS bill goes out', async () => {
    fake.rows = [line('a1', jobA, 120_000), line('a2', jobA, 30_000), line('b1', jobB, 9_900)];
    const run = tally();
    await syncLedgerFeed(owner, run);
    expect(run).toMatchObject({ created: 3, wmsRemoved: 1 });
    const [setting] = await org.query<{ billed_source: string }>(
      'select billed_source from pulse.settings where org_id = $1',
      [org.orgId],
    );
    expect(setting!.billed_source).toBe('ledger');
    const billed = await billedByJob();
    // Job A: the Ledger lines (1,500.00) plus the WMS bill of the closed month, which stays as it was.
    expect(billed[jobA]).toBe(String(120_000 + 30_000 + 50_000));
    expect(billed[jobB]).toBe('9900');
    const wms = await org.query<{ ref: string }>(
      "select source_ref as ref from pulse.revenue_entries where org_id = $1 and source = 'wms' and deleted_at is null",
      [org.orgId],
    );
    expect(wms.map((row) => row.ref)).toEqual(['wms:bill:closed']);
  }, 60_000);

  it('running twice changes nothing', async () => {
    const run = tally();
    await syncLedgerFeed(owner, run);
    expect(run).toMatchObject({ created: 0, updated: 0, removed: 0, wmsRemoved: 0 });
  }, 60_000);

  it('a credit note lowers billed, and a line that leaves Ledger leaves Pulse', async () => {
    fake.rows = [line('a1', jobA, 120_000), line('a2', jobA, 30_000), line('c1', jobA, -20_000)];
    const run = tally();
    await syncLedgerFeed(owner, run);
    expect(run).toMatchObject({ created: 1, removed: 1 });
    const billed = await billedByJob();
    expect(billed[jobA]).toBe(String(120_000 + 30_000 - 20_000 + 50_000));
    expect(billed[jobB]).toBeUndefined();
  }, 60_000);

  it('asks the feed only up to today, and a row Pulse refuses is skipped while the rest come in', async () => {
    const today = day(0);
    const cost = (id: string, date: string, cents: number): PulseFeedRow => ({
      kind: 'cost',
      ref: `ledger:line:${id}`,
      jobId: jobA,
      clientCustomerId: customerId,
      entryDate: date,
      amountCents: String(cents),
      category: 'packaging',
      scope: 'job',
      label: 'Cartons Inc',
      serviceLabel: null,
      documentNumber: 'BILL-1041',
    });
    // An approved bill dated three days ahead (BILL-1041 on the kitstak seed) next to one dated today.
    fake.rows = [
      line('a1', jobA, 120_000),
      line('a2', jobA, 30_000),
      line('c1', jobA, -20_000),
      cost('f1', day(-3), 7_500),
      cost('t1', day(1), 2_500),
    ];
    const run = tally();
    await syncLedgerFeed(owner, run, today);
    expect(fake.range?.to).toBe(today);
    expect(run.skipped).toBe(1);
    expect(run.refused.map((row) => row.ref)).toEqual(['ledger:line:f1']);
    expect(run.refused[0]!.reason).toMatch(/cannot be dated after today/);
    expect(run.created).toBe(1);
    const costs = await org.query<{ ref: string }>(
      "select source_ref as ref from pulse.cost_entries where org_id = $1 and source = 'ledger' and deleted_at is null",
      [org.orgId],
    );
    expect(costs.map((row) => row.ref)).toEqual(['ledger:line:t1']);
  }, 60_000);

  it('runLedgerSync finishes ok even when one Ledger row is dated after today', async () => {
    const { runLedgerSync } = await import('./sync-ledger');
    const result = await runLedgerSync(owner, 'manual');
    expect(result.status).toBe('ok');
    const [state] = await org.query<{ last_status: string }>(
      "select last_status from pulse.sync_state where org_id = $1 and source = 'ledger'",
      [org.orgId],
    );
    expect(state!.last_status).toBe('ok');
  }, 60_000);

  // DATA-07: a worker that died holding the lease never clears it. Time does.
  it('a Ledger sync whose worker was lost is taken over once its five minute lease runs out', async () => {
    const { runLedgerSync } = await import('./sync-ledger');
    await org.query(
      "update pulse.sync_state set locked_until = now() + interval '5 minutes' where org_id = $1 and source = 'ledger'",
      [org.orgId],
    );
    expect((await runLedgerSync(owner, 'manual')).status).toBe('skipped');
    await org.query(
      "update pulse.sync_state set locked_until = now() - interval '1 second' where org_id = $1 and source = 'ledger'",
      [org.orgId],
    );
    expect((await runLedgerSync(owner, 'manual')).status).toBe('ok');
    const state = await org.query<{ free: boolean; last_status: string }>(
      "select locked_until is null as free, last_status from pulse.sync_state where org_id = $1 and source = 'ledger'",
      [org.orgId],
    );
    expect(state).toEqual([{ free: true, last_status: 'ok' }]);
  }, 60_000);

  it('a Ledger row cannot be changed by hand', async () => {
    const [row] = await org.query<{ id: string }>(
      "select id from pulse.revenue_entries where org_id = $1 and source = 'ledger' and deleted_at is null limit 1",
      [org.orgId],
    );
    const error = await saveRevenue(owner, {
      id: row!.id,
      jobId: jobA,
      revenueDate: recent,
      kind: 'invoice',
      amountCents: 1,
      approved: true,
    }).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(String((error as { message?: string } | null)?.message)).toMatch(/comes from KitStak Ledger/);
  }, 60_000);
  it('Ready to bill offers Create invoice in Ledger for the customer in view, and names program billed jobs', async () => {
    const { buildReport } = await import('./reports');
    const { jobsBilledThroughPrograms } = await import('./sync-ledger');
    const [client] = await org.query<{ id: string }>(
      'select id from pulse.clients where org_id = $1 limit 1',
      [org.orgId],
    );
    const report = await buildReport(owner, 'ready-to-bill', {
      from: day(30),
      to: day(0),
      clientId: client!.id,
    });
    expect(report.invoiceLink?.endsWith(`/invoices/new?from=pulse&customer=${customerId}`)).toBe(true);
    const [pm] = await org.query<{ ok: boolean }>(
      "select to_regclass('pm.projects') is not null and to_regclass('core.record_links') is not null as ok",
    );
    if (!pm?.ok) return;
    const [program] = await org.query<{ id: string }>(
      "insert into pm.projects (org_id, key, name, position, kind) values ($1, 'APX', 'Apex kit program', 'a0', 'program') returning id",
      [org.orgId],
    );
    await org.query(
      "insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation) values ($1, 'pm_program', $2, 'pulse_job', $3, 'bills_to')",
      [org.orgId, program!.id.toUpperCase(), jobA.toUpperCase()],
    );
    const programs = await jobsBilledThroughPrograms(owner, [jobA, jobB]);
    expect([...programs.entries()]).toEqual([[jobA, 'Apex kit program']]);
  }, 60_000);
});

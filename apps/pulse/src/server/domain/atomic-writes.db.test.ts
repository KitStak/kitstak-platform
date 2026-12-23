/**
 * Writes that are several steps for the code and one step for the person (DB-05), against the
 * local database: a bulk add, a scenario that becomes a job, and a warehouse row that moves to
 * another day. Each one is saved whole or not at all. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EMPTY_CALC } from '@/features/calculator/calc-model';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  addJobLink,
  createClient,
  createJob,
  createJobFromScenario,
  pullWmsUsage,
  saveCostsBulk,
  saveMaterialUsage,
  saveQuoteScenario,
  saveRevenueBulk,
} from './test-exports';

/** The activity verb whose line fails to save, to break a write at that step. */
const failing = vi.hoisted(() => ({ verb: null as string | null }));

vi.mock('./activity', async (importOriginal) => {
  const original = await importOriginal<typeof import('./activity')>();
  const { scoped } = await import('@/server/db/scope');
  const logActivity: typeof original.logActivity = scoped(async function logActivity(executor, ctx, entries) {
    for (const line of Array.isArray(entries) ? entries : [entries])
      if (failing.verb !== null && line.verb === failing.verb)
        throw new Error(`test: the ${line.verb} line could not be saved`);
    return original.logActivity(executor, ctx, entries);
  }, 1);
  return { ...original, logActivity };
});

const ready = await databaseReady();

const NO_JOB = '99999999-9999-4999-8999-999999999999';

describe.skipIf(!ready)('a bulk add is one transaction', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let jobId: string;

  beforeAll(async () => {
    org = await createTestOrg('pulse-atomic-bulk');
    owner = await org.member('owner', 'Bulk Owner');
    const client = await createClient(owner, { name: 'Bulk Client' });
    const job = await createJob(owner, {
      name: 'Bulk job',
      clientId: client.id,
      status: 'active',
      plannedUnits: '100',
      unitPrice: '5.0000',
    });
    jobId = job.id;
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  /** Every row and activity line of a ledger, deleted ones too. */
  const left = async (table: 'cost_entries' | 'revenue_entries', entity: 'cost' | 'revenue') => {
    const [rows] = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.${table} where org_id = $1`,
      [org.orgId],
    );
    const [lines] = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.activity where org_id = $1 and entity_type = $2`,
      [org.orgId, entity],
    );
    return { rows: rows!.n, lines: lines!.n };
  };

  it('a cost row that fails takes the rows before it back out, with no deleted row or activity line left', async () => {
    await expect(
      saveCostsBulk(owner, [
        { jobId, costDate: '2026-12-01', category: 'freight', amountCents: 12_500 },
        { jobId, costDate: '2026-12-02', category: 'freight', amountCents: 7_500 },
        { jobId: NO_JOB, costDate: '2026-12-03', category: 'freight', amountCents: 100 },
      ]),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/^Row 3: .* Nothing was added\.$/),
      fields: expect.objectContaining({ 'rows.2': expect.any(String) }),
    });
    expect(await left('cost_entries', 'cost')).toEqual({ rows: 0, lines: 0 });
  }, 60_000);

  it('a revenue row that fails takes the rows before it back out', async () => {
    await expect(
      saveRevenueBulk(owner, [
        { jobId, revenueDate: '2026-12-01', kind: 'fee', amountCents: 50_000 },
        { jobId: NO_JOB, revenueDate: '2026-12-02', kind: 'fee', amountCents: 100 },
      ]),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^Row 2: .* Nothing was added\.$/) });
    expect(await left('revenue_entries', 'revenue')).toEqual({ rows: 0, lines: 0 });
  }, 60_000);

  it('a failure in the last step of a row (its activity line) leaves nothing either', async () => {
    failing.verb = 'cost.logged';
    try {
      await expect(
        saveCostsBulk(owner, [{ jobId, costDate: '2026-12-01', category: 'freight', amountCents: 12_500 }]),
      ).rejects.toMatchObject({ message: 'Row 1: Something went wrong on our side. Nothing was added.' });
    } finally {
      failing.verb = null;
    }
    expect(await left('cost_entries', 'cost')).toEqual({ rows: 0, lines: 0 });
  }, 60_000);

  it('good rows are all saved, in order, each with its activity line', async () => {
    const saved = await saveCostsBulk(owner, [
      { jobId, costDate: '2026-12-01', category: 'freight', amountCents: 12_500 },
      { jobId, costDate: '2026-12-02', category: 'freight', amountCents: 7_500 },
    ]);
    expect(saved.map((row) => [row.costDate, row.amountCents])).toEqual([
      ['2026-12-01', 12_500],
      ['2026-12-02', 7_500],
    ]);
    expect(await left('cost_entries', 'cost')).toEqual({ rows: 2, lines: 2 });
  }, 60_000);
});

describe.skipIf(!ready)('a scenario becomes a job in one transaction', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let clientId: string;

  beforeAll(async () => {
    org = await createTestOrg('pulse-atomic-quote');
    owner = await org.member('owner', 'Quote Owner');
    clientId = (await createClient(owner, { name: 'Quote Client' })).id;
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  });

  const scenario = (name: string) =>
    saveQuoteScenario(owner, {
      name,
      inputs: {
        ...EMPTY_CALC,
        clientId,
        units: '10000',
        standardUph: '40',
        crew: [{ laborClassId: null, label: 'Packers', headcount: '5', rate: '22.00' }],
        materialPerUnit: '0.45',
        targetMarginPct: '30',
      },
    });

  const jobsFrom = (scenarioId: string) =>
    org.query<{ id: string; number: string }>(
      `select j.id, j.number from pulse.jobs j join pulse.job_plans p on p.job_id = j.id
        where j.org_id = $1 and p.origin = 'calculator' and p.origin_ref = $2`,
      [org.orgId, scenarioId],
    );

  const scenarioState = async (scenarioId: string) =>
    (
      await org.query<{ job_id: string | null; status: string }>(
        `select job_id, status from pulse.quote_scenarios where id = $1`,
        [scenarioId],
      )
    )[0];

  it('when marking the scenario fails, no job is left behind and a retry makes exactly one', async () => {
    const saved = await scenario('Holiday kit');
    failing.verb = 'scenario.became_job';
    try {
      await expect(
        createJobFromScenario(owner, { scenarioId: saved.id, name: 'Holiday kit job' }),
      ).rejects.toThrow(/could not be saved/);
    } finally {
      failing.verb = null;
    }
    expect(await jobsFrom(saved.id)).toEqual([]);
    expect(await scenarioState(saved.id)).toEqual({ job_id: null, status: 'draft' });

    const made = await createJobFromScenario(owner, { scenarioId: saved.id, name: 'Holiday kit job' });
    expect(await jobsFrom(saved.id)).toEqual([{ id: made.jobId, number: made.jobNumber }]);
    expect(await scenarioState(saved.id)).toEqual({ job_id: made.jobId, status: 'won' });
  }, 60_000);

  it('two clicks at the same moment make one job; the second is told which job it became', async () => {
    const saved = await scenario('Spring kit');
    const results = await Promise.allSettled([
      createJobFromScenario(owner, { scenarioId: saved.id, name: 'Spring kit job A' }),
      createJobFromScenario(owner, { scenarioId: saved.id, name: 'Spring kit job B' }),
    ]);
    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.filter((result) => result.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const jobs = await jobsFrom(saved.id);
    expect(jobs).toHaveLength(1);
    expect(String((lost[0] as PromiseRejectedResult).reason?.message)).toBe(
      `This scenario already became job ${jobs[0]!.number}. Save it under a new name to make another job.`,
    );
    expect((await scenarioState(saved.id))?.job_id).toBe(jobs[0]!.id);
  }, 60_000);
});

const WO = '11111111-1111-4111-8111-0000000000a1';
const KIT = 'kit-product-a1';
const PART = 'part-a1';
const WC = '22222222-2222-4222-8222-0000000000a1';

describe.skipIf(!ready)(
  'a warehouse row moves to its day and takes the ref of that day in one transaction',
  () => {
    let org: TestOrg;
    let owner: DomainContext;
    let jobNumber: string;
    let schema: string;
    let oldRowId: string;

    beforeAll(async () => {
      org = await createTestOrg('pulse-atomic-wms');
      owner = await org.member('owner', 'Move Owner');
      schema = `wms_${org.orgId.replace(/-/g, '')}`;
      await org.query(`create schema "${schema}"`);
      await org.query(`create table "${schema}".warehouses (id text primary key)`);
      await org.query(`create table "${schema}".shipment_orders (id text primary key)`);
      await org.query(
        `create table "${schema}".products (id text primary key, sku text, name text, purchase_price double precision)`,
      );
      await org.query(
        `create table "${schema}".work_orders (id text primary key, code text, kit_product_id text, actual_start_at text, actual_finish_at text)`,
      );
      await org.query(
        `create table "${schema}".work_order_components (id text primary key, work_order_id text, component_product_id text, consumed_qty integer)`,
      );
      await org.query(
        `create table "${schema}".inventory_transactions (id text primary key, type text, product_id text, work_order_id text, from_location_id text, to_location_id text, uom_qty integer, at text)`,
      );
      await org.query(
        `insert into "${schema}".products values ($1, 'KIT-A1', 'Kit', 0), ($2, 'MOVE-A', 'Part A', 1.25)`,
        [KIT, PART],
      );
      await org.query(
        `insert into "${schema}".work_orders values ($1, 'WO000881', $2, '2026-10-13T14:00:00Z', '2026-10-13T20:00:00Z')`,
        [WO, KIT],
      );
      await org.query(`insert into "${schema}".work_order_components values ($1, $2, $3, 8)`, [WC, WO, PART]);
      await org.query(
        `insert into "${schema}".inventory_transactions values ('t1', 'Kitting', $1, $2, 'loc', null, 8, '2026-10-13T15:00:00.000Z')`,
        [PART, WO],
      );
      await org.query(
        `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
        [org.orgId, schema],
      );
      const client = await createClient(owner, { name: 'Move Client' });
      const job = await createJob(owner, {
        name: 'Kit build',
        clientId: client.id,
        status: 'active',
        plannedUnits: '8',
        unitPrice: '5.0000',
      });
      jobNumber = job.number;
      const other = await createJob(owner, {
        name: 'Another build',
        clientId: client.id,
        status: 'active',
        plannedUnits: '8',
        unitPrice: '5.0000',
      });
      await org.query(`update pulse.sites set timezone = 'UTC' where org_id = $1`, [org.orgId]);
      await addJobLink(owner, job.id, { targetType: 'wms_work_order', targetId: WO, title: 'WO000881' });
      const system: DomainContext = { ...owner, actorKind: 'system' };
      // What an older pull left behind: the parts dated on the sync day.
      const old = await saveMaterialUsage(system, {
        jobId: job.id,
        usageDate: '2026-11-18',
        itemSku: 'MOVE-A',
        itemName: 'Part A',
        quantityUsed: '8',
        unitCost: '1.2500',
        source: 'wms',
        sourceRef: `woc:${WC}:2026-11-18:8`,
      });
      oldRowId = old.id;
      // A row of another job already holds the ref of the right day, so the ref of the moved row cannot be set.
      await saveMaterialUsage(system, {
        jobId: other.id,
        usageDate: '2026-10-13',
        itemSku: 'MOVE-A',
        itemName: 'Part A',
        quantityUsed: '1',
        unitCost: '1.2500',
        source: 'wms',
        sourceRef: `woc:${WC}:2026-10-13`,
      });
    }, 60_000);

    afterAll(async () => {
      if (!org) return;
      await org.query('delete from core.wms_tenants where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
      await org.destroy();
    });

    it('when the ref cannot be set the row stays on its old day, under its old ref', async () => {
      await expect(pullWmsUsage(owner, jobNumber)).rejects.toThrow();
      const [row] = await org.query<{ day: string; ref: string; version: number }>(
        `select usage_date::text as day, source_ref as ref, version from pulse.material_usage where id = $1`,
        [oldRowId],
      );
      expect(row).toEqual({ day: '2026-11-18', ref: `woc:${WC}:2026-11-18:8`, version: 1 });
      const moved = await org.query(
        `select 1 from pulse.activity where org_id = $1 and entity_id = $2 and verb = 'material.edited'`,
        [org.orgId, oldRowId],
      );
      expect(moved).toEqual([]);
    }, 60_000);
  },
);

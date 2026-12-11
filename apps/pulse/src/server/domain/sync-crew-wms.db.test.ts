/**
 * Crew job hours on a warehouse build line (docs/crew/SPEC.md 8.2, "A person keeps the day"). The WMS
 * sync writes a build line with units and no labor on shift `day` in the job's default class; Crew
 * job hours for the same job, day and class cannot sit next to it (one live line per key), so the
 * Crew reader fills in its labor and the line stays the warehouse's. Both readers are replaced with
 * fakes in their own shapes; the Pulse side, the WMS sync included, runs for real on a throwaway org.
 * Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CrewApprovedHoursRow, CrewSuggestedJobHours } from '@kitstak/crew-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { WmsBuildDay, WmsWorkOrder } from '@/server/integrations/wms';
import type { DomainContext } from './_shared';

const fake = vi.hoisted(() => ({
  rows: [] as CrewApprovedHoursRow[],
  suggestions: [] as CrewSuggestedJobHours[],
  orders: [] as WmsWorkOrder[],
  builds: [] as WmsBuildDay[],
  /** Runs once inside the next `assertOpen`: another writer between the WMS sync's read and its write. */
  between: null as (() => Promise<void>) | null,
}));

vi.mock('@/server/integrations/crew', () => ({
  crewReady: async () => true,
  crewApprovedHours: async () => ({ available: true, rows: fake.rows, weeks: [] }),
  crewSuggestedHours: async () => ({ available: true, rows: fake.suggestions }),
}));
vi.mock('@/server/integrations/detect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/integrations/detect')>()),
  integrationAvailability: async () => ({ crm: false, wms: true, projects: false }),
}));
vi.mock('./recalc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./recalc')>();
  return {
    ...actual,
    assertOpen: async (...args: Parameters<typeof actual.assertOpen>) => {
      const between = fake.between;
      fake.between = null;
      if (between) await between();
      return actual.assertOpen(...args);
    },
  };
});
vi.mock('@/server/integrations/wms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/integrations/wms')>()),
  listWorkOrders: async () => fake.orders,
  workOrderBuildsByDay: async () => fake.builds,
  listBilledRevenue: async () => [],
  listBillWorkOrderLines: async () => [],
  listVasRecords: async () => null,
  listContractPrices: async () => [],
  listShippedByDay: async () => [],
  listRecentShipments: async () => [],
}));

const {
  addJobLink,
  createClient,
  createJob,
  createSite,
  getLogGrid,
  runCrewSync,
  runSync,
  saveProductionEntry,
  updateSettings,
} = await import('./test-exports');
const ready = await databaseReady();

const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const PERSON = '00000000-0000-4000-8000-000000000201';
const ORDER = 'wo-crew-fill-1';

describe.skipIf(!ready)('Crew job hours fill the labor of a warehouse build line', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let siteId: string;
  let jobId: string;
  const workDate = day(5);

  const crewDay = (regular: string, date: string = workDate, overtime = '0.00'): CrewApprovedHoursRow => ({
    personId: PERSON,
    number: '401',
    name: 'Person 401',
    siteId: 'crew-site',
    siteCode: 'WF1',
    pulseSiteId: null,
    weekStart: date,
    workDate: date,
    laborClassId: null,
    laborClassCode: null,
    pulseLaborClassId: null,
    regularHours: regular,
    overtimeHours: overtime,
    doubleTimeHours: '0.00',
    totalHours: (Number(regular) + Number(overtime)).toFixed(2),
    approvedAt: new Date(Date.now() + 2_000).toISOString(),
    segmentMinutes: 600,
    jobMinutes: [{ pulseJobId: jobId, minutes: 600 }],
  });
  const crewSync = async () => {
    const result = await runCrewSync(owner, 'manual');
    expect(result.status).toBe('ok');
    return result;
  };
  const wmsSync = async (kits: number, more: WmsBuildDay[] = []) => {
    fake.builds = [{ workOrderId: ORDER, workDate, kits }, ...more];
    const [result] = await runSync(owner, 'wms');
    expect(result?.status).toBe('ok');
  };
  const chipJobs = async (date: string): Promise<string[]> => {
    fake.suggestions = [
      { pulseJobId: jobId, pulseLaborClassId: null, laborHours: '8.00', people: 1, stillWorking: 0 },
    ];
    return ((await getLogGrid(owner, { siteId, date })).crewHours ?? []).map((item) => item.jobId);
  };
  const lines = (date: string = workDate) =>
    org.query<{
      id: string;
      source: string;
      hours: string;
      overtime: string;
      setup: string;
      headcount: string | null;
      units: string;
      note: string | null;
      confirmed: boolean;
    }>(
      `select id, source, hours::text as hours, overtime_hours::text as overtime, setup_hours::text as setup, headcount::text as headcount,
              units_good::text as units, note, hours_confirmed as confirmed
         from pulse.production_entries where org_id = $1 and job_id = $2 and work_date = $3::date and deleted_at is null`,
      [org.orgId, jobId, date],
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-crew-wms-fill');
    owner = await org.member('owner', 'Fill Owner');
    siteId = (
      await createSite(owner, { code: 'WF1', name: 'WF1', timezone: 'America/New_York', isDefault: true })
    ).id;
    await updateSettings(owner, { defaultLoadedRateCents: 3000, wmsSyncMaterials: false });
    const client = await createClient(owner, { name: 'Harbor Kits' });
    jobId = (await createJob(owner, { name: 'Gift sets', clientId: client.id, status: 'active' })).id;
    await addJobLink(owner, jobId, {
      targetType: 'wms_work_order',
      targetId: ORDER,
      title: 'WO000301 Gift sets',
      status: 'In progress',
      url: `/work-orders/${ORDER}`,
    });
    fake.orders = [
      {
        id: ORDER,
        code: 'WO000301',
        status: 'In progress',
        type: null,
        note: null,
        clientId: null,
        clientName: null,
        kitSku: null,
        kitName: 'Gift sets',
        requestedQty: 500,
        finishedQty: 120,
        plannedFinish: null,
        actualFinish: null,
        materialPlannedCents: 0,
        materialConsumedCents: 0,
        path: `/work-orders/${ORDER}`,
      },
    ];
    await updateSettings(owner, { crewAutoJobHours: true });
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
  });

  it('the build line gets the Crew labor; its source, units and note stay', async () => {
    await wmsSync(120);
    const [built] = await lines();
    expect(built).toMatchObject({ source: 'wms', hours: '0.00', units: '120.000', headcount: null });
    fake.rows = [crewDay('8.00')];
    expect((await crewSync()).jobLines).toMatchObject({ created: 1, removed: 0 });
    expect(await lines()).toEqual([
      expect.objectContaining({
        id: built!.id,
        source: 'wms',
        hours: '8.00',
        setup: '0.00',
        headcount: '1.00',
        units: '120.000',
        note: built!.note,
        confirmed: true,
      }),
    ]);
    const [cost] = await org.query<{ cents: string }>(
      `select labor_cost_cents::text as cents from pulse.production_entries where id = $1`,
      [built!.id],
    );
    expect(Number(cost?.cents)).toBeGreaterThan(0);
  }, 60_000);

  it('running the Crew sync again changes nothing, and Log work offers no "Use these hours" there', async () => {
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
    fake.suggestions = [
      { pulseJobId: jobId, pulseLaborClassId: null, laborHours: '8.00', people: 1, stillWorking: 0 },
    ];
    const grid = await getLogGrid(owner, { siteId, date: workDate });
    expect(grid.crewHours ?? []).toEqual([]);
  }, 60_000);

  it('the WMS sync running again moves the units and keeps the labor', async () => {
    await wmsSync(150);
    expect(await lines()).toEqual([
      expect.objectContaining({ source: 'wms', hours: '8.00', units: '150.000' }),
    ]);
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);

  it('Crew hours gone: only the labor goes back to 0, the line and its units stay', async () => {
    fake.rows = [];
    expect((await crewSync()).jobLines).toMatchObject({ removed: 1 });
    expect(await lines()).toEqual([
      expect.objectContaining({
        source: 'wms',
        hours: '0.00',
        headcount: null,
        units: '150.000',
        confirmed: false,
      }),
    ]);
    // Its labor is gone, so Log work offers "Use these hours" there again.
    expect(await chipJobs(workDate)).toEqual([jobId]);
    // Approved again: the labor comes back on the same line.
    fake.rows = [crewDay('8.00')];
    await crewSync();
    expect(await lines()).toEqual([
      expect.objectContaining({ source: 'wms', hours: '8.00', units: '150.000' }),
    ]);
  }, 60_000);

  it('a person who changes the filled hours takes the day: the sync stops there', async () => {
    const [line] = await lines();
    await saveProductionEntry(owner, { id: line!.id, jobId, workDate, hours: '9', headcount: '1' });
    fake.rows = [crewDay('10.00')];
    const result = await crewSync();
    expect(result.jobLines).toMatchObject({ created: 0, updated: 0, removed: 0, leftAlone: 1 });
    expect(await lines()).toEqual([expect.objectContaining({ id: line!.id, source: 'wms', hours: '9.00' })]);
    await wmsSync(160);
    expect(await lines()).toEqual([
      expect.objectContaining({ source: 'wms', hours: '9.00', units: '160.000' }),
    ]);
  }, 60_000);

  it('a WMS sync write that read the line before a Crew fill keeps crew_job and the locked fields', async () => {
    const other = day(6);
    await wmsSync(160, [{ workOrderId: ORDER, workDate: other, kits: 100 }]);
    const [line] = await lines(other);
    expect(line).toMatchObject({ source: 'wms', hours: '0.00', units: '100.000' });
    fake.rows = [crewDay('10.00'), crewDay('8.00', other)];
    // Between the WMS sync's read of the line and its write: the Crew fill, and a person's lock.
    fake.between = async () => {
      expect((await crewSync()).jobLines).toMatchObject({ created: 1 });
      await org.query(
        `update pulse.production_entries set meta = jsonb_set(meta, '{locked_fields}', '["note"]'::jsonb) where id = $1`,
        [line!.id],
      );
    };
    await wmsSync(160, [{ workOrderId: ORDER, workDate: other, kits: 110 }]);
    expect(fake.between).toBeNull();
    const [after] = await org.query<{ units: string; hours: string; meta: Record<string, unknown> }>(
      `select units_good::text as units, hours::text as hours, meta from pulse.production_entries where id = $1`,
      [line!.id],
    );
    expect(after).toMatchObject({ units: '110.000', hours: '8.00' });
    expect(after?.meta).toMatchObject({ crew_job: { filled: true, hours: '8.00' }, locked_fields: ['note'] });
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);

  const lineMeta = async (id: string) =>
    (
      await org.query<{ meta: Record<string, unknown>; version: number }>(
        `select meta, version from pulse.production_entries where id = $1`,
        [id],
      )
    )[0]!;
  const d6 = { workOrderId: ORDER, workDate: day(6), kits: 110 };

  it('Crew first, then the first WMS build: units land on the Crew line, labor kept, no lock', async () => {
    const d7 = day(7);
    fake.rows = [...fake.rows, crewDay('8.00', d7)];
    expect((await crewSync()).jobLines).toMatchObject({ created: 1 });
    const [crew] = await lines(d7);
    expect(crew).toMatchObject({ source: 'crew', hours: '8.00', units: '0.000' });
    await wmsSync(160, [d6, { workOrderId: ORDER, workDate: d7, kits: 50 }]);
    expect(await lines(d7)).toEqual([
      expect.objectContaining({
        id: crew!.id,
        source: 'wms',
        hours: '8.00',
        headcount: '1.00',
        units: '50.000',
        note: 'Built in the warehouse. Add people and hours.',
      }),
    ]);
    const { meta, version } = await lineMeta(crew!.id);
    expect(meta.locked_fields ?? []).toEqual([]);
    expect(meta.crew_job).toMatchObject({ filled: true, hours: '8.00' });
    // Both again, in either order: nothing changes.
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
    await wmsSync(160, [d6, { workOrderId: ORDER, workDate: d7, kits: 50 }]);
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect((await lineMeta(crew!.id)).version).toBe(version);
    // The WMS sync then moves units only.
    await wmsSync(160, [d6, { workOrderId: ORDER, workDate: d7, kits: 70 }]);
    expect(await lines(d7)).toEqual([expect.objectContaining({ hours: '8.00', units: '70.000' })]);
    // Crew hours removed afterwards: only the labor goes, the line and its units stay.
    fake.rows = fake.rows.filter((row) => row.workDate !== d7);
    expect((await crewSync()).jobLines).toMatchObject({ removed: 1 });
    expect(await lines(d7)).toEqual([
      expect.objectContaining({
        id: crew!.id,
        source: 'wms',
        hours: '0.00',
        headcount: null,
        units: '70.000',
      }),
    ]);
  }, 60_000);

  it('Crew first with overtime, then the WMS build: the build lands and the overtime stays', async () => {
    const d8 = day(8);
    fake.rows = [...fake.rows, crewDay('8.00', d8, '1.50')];
    await crewSync();
    const [crew] = await lines(d8);
    expect(crew).toMatchObject({ source: 'crew', hours: '9.50', overtime: '1.50' });
    await wmsSync(160, [d6, { workOrderId: ORDER, workDate: d8, kits: 40 }]);
    expect(await lines(d8)).toEqual([
      expect.objectContaining({
        id: crew!.id,
        source: 'wms',
        hours: '9.50',
        overtime: '1.50',
        units: '40.000',
      }),
    ]);
    expect((await crewSync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);
});

import { runFeedPull } from '@kitstak/db/feed-pulls';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
/**
 * Approved Crew hours as paid hours (docs/crew/SPEC.md 8.2 flow out 1, 13 "Pulse reader"): an approved
 * week comes in, a reopened week goes out, a closed Pulse month is skipped, and running twice changes
 * nothing. With "Put Crew job hours on Log work" on, approved job hours also become Log work lines on
 * the right job, and never on a job of another workspace or on top of a line a person saved. The Crew reader is replaced with a fake that answers in the bridge's shape (the bridge's own
 * database test proves those numbers equal the timesheet); the Pulse side runs for real on a throwaway
 * org. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  CrewApprovedHours,
  CrewApprovedHoursRow,
  CrewSuggestedJobHours,
  CrewWeekState,
} from '@kitstak/crew-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const fake = vi.hoisted(() => ({
  rows: [] as CrewApprovedHoursRow[],
  weeks: [] as CrewWeekState[],
  fail: false,
  ready: true,
  /** Log grid suggestions; null answers the one fixed row the first block expects. */
  suggestions: null as CrewSuggestedJobHours[] | null,
}));

vi.mock('@/server/integrations/crew', () => ({
  crewReady: async () => fake.ready,
  crewOwnsTime: async () => fake.ready,
  crewApprovedHours: async (): Promise<CrewApprovedHours> =>
    fake.fail
      ? { available: false, reason: 'failed' }
      : { available: true, rows: fake.rows, weeks: fake.weeks },
  crewSuggestedHours: async () => ({
    available: true,
    rows: fake.suggestions ?? [
      {
        pulseJobId: '00000000-0000-4000-8000-0000000000aa',
        pulseLaborClassId: null,
        laborHours: '46.50',
        people: 6,
        stillWorking: 2,
      },
    ],
  }),
}));

const {
  createClient,
  createJob,
  createLaborClass,
  createSite,
  deleteProductionEntries,
  getLogGrid,
  restoreProductionEntries,
  runCrewSync,
  getCrewConnection,
  crewJobSuggestions,
  saveProductionEntry,
  savePunches,
  deletePunches,
  restorePunches,
  savePaidHours,
  deletePaidHours,
  createImportBatch,
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  undoImportBatch,
  setMemberRole,
  updateSettings,
} = await import('./test-exports');
const ready = await databaseReady();

const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!ready)('Crew hours in Pulse (SPEC 8.2)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let siteId: string;
  const thisWeek = [day(10), day(9)];
  const closedDay = day(70);

  const row = (
    personId: string,
    number: string,
    workDate: string,
    regular: string,
    overtime = '0.00',
    doubleTime = '0.00',
    siteCode = 'KS2',
  ): CrewApprovedHoursRow => {
    const total = (Number(regular) + Number(overtime) + Number(doubleTime)).toFixed(2);
    return {
      personId,
      number,
      name: `Person ${number}`,
      siteId: 'crew-site',
      siteCode,
      pulseSiteId: null,
      weekStart: workDate,
      workDate,
      laborClassId: null,
      laborClassCode: null,
      pulseLaborClassId: null,
      regularHours: regular,
      overtimeHours: overtime,
      doubleTimeHours: doubleTime,
      totalHours: total,
      approvedAt: new Date().toISOString(),
      segmentMinutes: 0,
      jobMinutes: [],
    };
  };
  const P1 = '00000000-0000-4000-8000-000000000001';
  const P2 = '00000000-0000-4000-8000-000000000002';

  beforeAll(async () => {
    org = await createTestOrg('pulse-crew');
    owner = await org.member('owner', 'Crew Owner');
    siteId = (
      await createSite(owner, { code: 'KS2', name: 'KS2', timezone: 'America/New_York', isDefault: true })
    ).id;
    // A closed Pulse month that holds one approved Crew day.
    await org.query(
      `insert into pulse.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())`,
      [org.orgId, closedDay],
    );
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const punches = () =>
    org.query<{ ref: string; code: string; hours: string; ot: string; day: string }>(
      `select source_ref as ref, employee_code as code, hours::text as hours, overtime_hours::text as ot, work_date::text as day from pulse.time_punches
        where org_id = $1 and source = 'crew' and deleted_at is null order by work_date, employee_code`,
      [org.orgId],
    );
  const paid = () =>
    org.query<{ day: string; hours: string }>(
      `select work_date::text as day, paid_hours::text as hours from pulse.paid_hours where org_id = $1 and deleted_at is null order by work_date`,
      [org.orgId],
    );

  it('brings an approved week in as punches and paid hours, double time inside overtime', async () => {
    fake.rows = [
      row(P1, '1001', thisWeek[0]!, '8.00', '1.50', '0.25'),
      row(P2, '1002', thisWeek[0]!, '8.00'),
      row(P1, '1001', thisWeek[1]!, '7.50'),
      row(P1, '1001', closedDay, '8.00'),
    ];
    fake.weeks = [
      {
        siteId: 'crew-site',
        pulseSiteId: null,
        weekStart: thisWeek[0]!,
        status: 'approved',
        at: new Date().toISOString(),
      },
    ];
    await org.query(
      `with e as (insert into core.event_outbox(id,org_id,source,kind,entity_id,body)
select id,$1::uuid,'crew','crew_feed.invalidated.v1',$1::uuid::text,
jsonb_build_object('eventId',id,'actorId',null,'tenantId',$1::uuid,'entityId',$1::uuid,'entityVersion',null,'type','crew_feed.invalidated.v1',
'entityType','crew_feed','source','crew','occurredAt','2026-01-01T00:00:00Z','payload',jsonb_build_object('operation','UPDATE','table','week_approvals'))
from (select gen_random_uuid() id) seed returning id,org_id)
insert into core.event_deliveries(event_id,org_id,consumer) select id,org_id,'pulse' from e`,
      [org.orgId],
    );
    const results: unknown[] = [];
    const pull = () =>
      withOrg(org.orgId, () =>
        runFeedPull(db, org.orgId, 'pulse', 'crew', async () => {
          const result = await runCrewSync(owner, 'cron');
          results.push(result);
          return result.status;
        }),
      );
    expect(await pull()).toBe(true);
    expect(await pull()).toBe(false);
    expect(results).toMatchObject([{ status: 'ok', created: 3, updated: 0, removed: 0, skippedClosed: 1 }]);
    expect(await punches()).toEqual([
      { ref: `crew:${P1}:${thisWeek[0]}:none`, code: '1001', hours: '9.75', ot: '1.75', day: thisWeek[0] },
      { ref: `crew:${P2}:${thisWeek[0]}:none`, code: '1002', hours: '8.00', ot: '0.00', day: thisWeek[0] },
      { ref: `crew:${P1}:${thisWeek[1]}:none`, code: '1001', hours: '7.50', ot: '0.00', day: thisWeek[1] },
    ]);
    expect(await paid()).toEqual([
      { day: thisWeek[0], hours: '17.75' },
      { day: thisWeek[1], hours: '7.50' },
    ]);
    expect((await getCrewConnection(owner)).livePunches).toBe(3);
  }, 60_000);

  it('running twice changes nothing', async () => {
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', created: 0, updated: 0, removed: 0 });
    expect(await punches()).toHaveLength(3);
  }, 60_000);

  // DATA-07: a worker that died holding the lease never clears it. Time does.
  it('a Crew sync whose worker was lost is taken over once its five minute lease runs out', async () => {
    await org.query(
      "update pulse.sync_state set locked_until = now() + interval '5 minutes' where org_id = $1 and source = 'crew'",
      [org.orgId],
    );
    expect(await runCrewSync(owner, 'manual')).toMatchObject({ status: 'skipped' });
    expect(await punches()).toHaveLength(3);
    await org.query(
      "update pulse.sync_state set locked_until = now() - interval '1 second' where org_id = $1 and source = 'crew'",
      [org.orgId],
    );
    expect(await runCrewSync(owner, 'manual')).toMatchObject({ status: 'ok', created: 0, updated: 0 });
    const state = await org.query<{ free: boolean; last_status: string }>(
      "select locked_until is null as free, last_status from pulse.sync_state where org_id = $1 and source = 'crew'",
      [org.orgId],
    );
    expect(state).toEqual([{ free: true, last_status: 'ok' }]);
  }, 60_000);

  it('a reopened week goes out of paid hours, and comes back when approved again', async () => {
    const approved = fake.rows;
    fake.rows = approved.filter((item) => item.workDate === closedDay);
    fake.weeks = [
      {
        siteId: 'crew-site',
        pulseSiteId: null,
        weekStart: thisWeek[0]!,
        status: 'reopened',
        at: new Date().toISOString(),
      },
    ];
    const out = await runCrewSync(owner, 'manual');
    expect(out).toMatchObject({ status: 'ok', removed: 3 });
    expect(await punches()).toEqual([]);
    expect(await paid()).toEqual([]);
    fake.rows = approved;
    const back = await runCrewSync(owner, 'manual');
    expect(back).toMatchObject({ status: 'ok', created: 3 });
    expect(await paid()).toHaveLength(2);
  }, 60_000);

  it('a changed day is updated in place; a site Pulse does not have is skipped', async () => {
    fake.rows = [
      ...fake.rows.filter((item) => !(item.personId === P2)),
      row(P2, '1002', thisWeek[0]!, '6.00'),
      row(P2, '1002', thisWeek[1]!, '8.00', '0.00', '0.00', 'NOPE'),
    ];
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', updated: 1, skipped: 1 });
    expect((await punches()).find((item) => item.code === '1002')).toMatchObject({ hours: '6.00' });
  }, 60_000);

  const checkedFile = async (
    headers: string[],
    cells: string[],
    stream: 'time_punches' | 'paid_hours' = 'time_punches',
  ) => {
    const { batch } = await createImportBatch(owner, {
      stream,
      fileName: 'hours.csv',
      headers,
      delimiter: ',',
      fileSize: 128,
    });
    await appendImportRows(owner, batch.id, [{ n: 2, cells }], { done: true });
    return checkImportBatch(owner, batch.id, { options: {} });
  };

  it('rejects manual and file writes, deletion, restore and undo after Crew takes over', async () => {
    const date = day(7);
    const input = { siteId, workDate: date, employeeCode: 'STANDALONE', hours: '2' };
    fake.ready = false;
    try {
      const first = (await savePunches(owner, [input])).punches[0]!;
      const archived = (await savePunches(owner, [{ ...input, employeeCode: 'ARCHIVE' }])).punches[0]!;
      await deletePunches(owner, [archived.id]);
      const headers = ['employee_id', 'work_date', 'hours', 'site_code'];
      const old = await checkedFile(headers, ['PAST', date, '4', 'KS2']);
      await commitImportBatch(owner, old.id);
      const pending = await checkedFile(headers, ['NEW', date, '5', 'KS2']);
      const before = await paid();
      fake.ready = true;
      await expect(savePunches(owner, [{ ...input, employeeCode: 'OTHER' }])).rejects.toThrow(/KitStak Crew/);
      await expect(savePunches(owner, [{ ...input, id: first.id, hours: '3' }])).rejects.toThrow(
        /KitStak Crew/,
      );
      await expect(savePunches(owner, [{ ...input, source: 'csv' }])).rejects.toThrow(/KitStak Crew/);
      await expect(deletePunches(owner, [first.id])).rejects.toThrow(/KitStak Crew/);
      await expect(restorePunches(owner, [archived.id])).rejects.toThrow(/KitStak Crew/);
      await expect(commitImportBatch(owner, pending.id)).rejects.toThrow(/KitStak Crew/);
      await expect(undoImportBatch(owner, old.id)).rejects.toThrow(/KitStak Crew/);
      expect(await paid()).toEqual(before);
      fake.ready = false;
      await undoImportBatch(owner, old.id);
      await deletePunches(owner, [first.id]);
    } finally {
      fake.ready = true;
    }
  }, 60_000);

  it('protects synced punches and derived pay even when Crew is no longer available', async () => {
    const date = thisWeek[0]!;
    const [crewRow] = await org.query<{ id: string; version: number }>(
      `select id,version from pulse.time_punches where org_id=$1 and source='crew' and deleted_at is null and employee_code='1001' and work_date=$2`,
      [org.orgId, date],
    );
    const [derived] = await org.query<{ id: string }>(
      `select id from pulse.paid_hours where org_id=$1 and work_date=$2 and deleted_at is null`,
      [org.orgId, date],
    );
    const before = await punches();
    const input = { siteId, workDate: date, employeeCode: '1001', hours: '1' };
    fake.ready = false;
    try {
      await expect(savePunches(owner, [{ ...input, ...crewRow! }])).rejects.toThrow(/KitStak Crew/);
      await expect(savePunches(owner, [{ ...input, source: 'crew' }])).rejects.toThrow(/KitStak Crew/);
      await expect(deletePunches(owner, [crewRow!.id])).rejects.toThrow(/KitStak Crew/);
      await expect(savePaidHours(owner, { siteId, workDate: date, paidHours: '1' })).rejects.toThrow(
        /punches/,
      );
      await expect(deletePaidHours(owner, derived!.id)).rejects.toThrow(/punches/);
      const payroll = await checkedFile(
        ['work_date', 'site_code', 'paid_hours'],
        [date, 'KS2', '1'],
        'paid_hours',
      );
      expect(payroll.counts.update).toBe(1);
      await expect(commitImportBatch(owner, payroll.id)).rejects.toThrow(/punches/);
      for (const byId of [true, false]) {
        const batch = await checkedFile(
          ['employee_id', 'work_date', 'hours', 'site_code', ...(byId ? ['entry_id'] : [])],
          ['1001', date, '6', 'KS2', ...(byId ? [crewRow!.id] : [])],
        );
        expect(batch.counts.update).toBe(1);
        await expect(commitImportBatch(owner, batch.id)).rejects.toThrow(/KitStak Crew/);
      }
      expect(await punches()).toEqual(before);
    } finally {
      fake.ready = true;
    }
  }, 60_000);

  it('a Crew read that fails keeps every row and says so', async () => {
    fake.fail = true;
    const before = await punches();
    const result = await runCrewSync(owner, 'manual');
    expect(result.status).toBe('failed');
    expect(await punches()).toEqual(before);
    fake.fail = false;
  }, 60_000);

  it('Log grid suggestions read Crew and write nothing', async () => {
    const before = await punches();
    const found = await crewJobSuggestions(owner, { siteId, date: thisWeek[0]! });
    expect(found).toEqual([
      {
        pulseJobId: '00000000-0000-4000-8000-0000000000aa',
        pulseLaborClassId: null,
        laborHours: '46.50',
        people: 6,
        stillWorking: 2,
      },
    ]);
    expect(await punches()).toEqual(before);
  }, 60_000);

  it('without Crew the sync is skipped quietly', async () => {
    fake.ready = false;
    expect(await runCrewSync(owner, 'manual')).toMatchObject({ status: 'skipped' });
    expect(await crewJobSuggestions(owner, { siteId, date: thisWeek[0]! })).toEqual([]);
    expect((await getCrewConnection(owner)).state).toBe('not_set_up');
    fake.ready = true;
  }, 60_000);
});

describe.skipIf(!ready)('Crew job hours on Log work (SPEC 8.2, switch on)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let jobA: string;
  let jobB: string;
  let cancelled: string;
  let foreignJob: string;
  const d1 = day(12);
  const d2 = day(11);
  const closedDay = day(75);
  const P1 = '00000000-0000-4000-8000-000000000011';
  const P2 = '00000000-0000-4000-8000-000000000012';
  const P3 = '00000000-0000-4000-8000-000000000013';
  const UNKNOWN = '00000000-0000-4000-8000-0000000000ff';
  // When the Crew weeks were approved: before the switch went on, then after it.
  const BEFORE = '2000-01-03T12:00:00.000Z';
  let approvedSince = BEFORE;

  const crewDay = (
    personId: string,
    number: string,
    workDate: string,
    hours: { regular: string; overtime?: string; doubleTime?: string },
    segmentMinutes: number,
    jobMinutes: { pulseJobId: string; minutes: number }[],
    approvedAt = approvedSince,
  ): CrewApprovedHoursRow => {
    const overtime = hours.overtime ?? '0.00';
    const doubleTime = hours.doubleTime ?? '0.00';
    return {
      personId,
      number,
      name: `Person ${number}`,
      siteId: 'crew-site',
      siteCode: 'JH1',
      pulseSiteId: null,
      weekStart: workDate,
      workDate,
      laborClassId: null,
      laborClassCode: null,
      pulseLaborClassId: null,
      regularHours: hours.regular,
      overtimeHours: overtime,
      doubleTimeHours: doubleTime,
      totalHours: (Number(hours.regular) + Number(overtime) + Number(doubleTime)).toFixed(2),
      approvedAt,
      segmentMinutes,
      jobMinutes,
    };
  };
  const week = (status: 'approved' | 'reopened'): CrewWeekState[] => [
    { siteId: 'crew-site', pulseSiteId: null, weekStart: d1, status, at: new Date().toISOString() },
  ];
  // P1 on d1: 8.00 regular, 1.50 overtime, 0.25 double time over 600 paid minutes: 300 on A, 200 on B,
  // 100 on no job. P2 on d1: 8.00 over 480 minutes, 240 on A and 240 on a job of another workspace.
  // P3 on d1: no job at all. P1 on d2: 4.00 on B, where a supervisor already saved a line.
  const approved = (): CrewApprovedHoursRow[] => [
    crewDay(P1, '2001', d1, { regular: '8.00', overtime: '1.50', doubleTime: '0.25' }, 600, [
      { pulseJobId: jobA, minutes: 300 },
      { pulseJobId: jobB, minutes: 200 },
    ]),
    crewDay(P2, '2002', d1, { regular: '8.00' }, 480, [
      { pulseJobId: jobA, minutes: 240 },
      { pulseJobId: foreignJob, minutes: 240 },
    ]),
    crewDay(P3, '2003', d1, { regular: '6.00' }, 360, [
      { pulseJobId: cancelled, minutes: 120 },
      { pulseJobId: UNKNOWN, minutes: 60 },
    ]),
    crewDay(P1, '2001', d2, { regular: '4.00' }, 240, [{ pulseJobId: jobB, minutes: 240 }]),
    crewDay(P1, '2001', closedDay, { regular: '8.00' }, 480, [{ pulseJobId: jobA, minutes: 480 }]),
  ];

  const lines = () =>
    org.query<{
      job_id: string;
      day: string;
      hours: string;
      ot: string;
      people: string | null;
      source: string;
      version: number;
    }>(
      `select job_id, work_date::text as day, hours::text as hours, overtime_hours::text as ot, headcount::text as people, source, version
         from pulse.production_entries where org_id = $1 and deleted_at is null order by work_date, job_id, source`,
      [org.orgId],
    );
  const laborCents = async (jobId: string): Promise<number> => {
    const [row] = await org.query<{ cents: string }>(
      `select coalesce(sum(labor_cost_cents), 0)::text as cents from pulse.production_entries where org_id = $1 and job_id = $2 and deleted_at is null`,
      [org.orgId, jobId],
    );
    return Number(row?.cents ?? 0);
  };
  const crewLine = async (jobId: string, workDate: string) => {
    const [row] = await org.query<{ id: string; version: number }>(
      `select id, version from pulse.production_entries where org_id = $1 and job_id = $2 and work_date = $3::date and source = 'crew' and deleted_at is null`,
      [org.orgId, jobId, workDate],
    );
    return row;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-crew-jobs');
    other = await createTestOrg('pulse-crew-jobs-other');
    owner = await org.member('owner', 'Crew Jobs Owner');
    await createSite(owner, { code: 'JH1', name: 'JH1', timezone: 'America/New_York', isDefault: true });
    await updateSettings(owner, { defaultLoadedRateCents: 3000 });
    const client = await createClient(owner, { name: 'Northwind Kits' });
    const job = (name: string) => createJob(owner, { name, clientId: client.id, status: 'active' });
    jobA = (await job('Gift sets')).id;
    jobB = (await job('Sample packs')).id;
    cancelled = (await job('Old order')).id;
    await org.query(`update pulse.jobs set status = 'cancelled' where id = $1`, [cancelled]);
    const otherOwner = await other.member('owner', 'Other Owner');
    await createSite(otherOwner, { code: 'OT1', name: 'OT1', timezone: 'America/New_York', isDefault: true });
    const otherClient = await createClient(otherOwner, { name: 'Elsewhere Co' });
    foreignJob = (
      await createJob(otherOwner, { name: 'Not yours', clientId: otherClient.id, status: 'active' })
    ).id;
    await org.query(
      `insert into pulse.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())`,
      [org.orgId, closedDay],
    );
    // A line a supervisor saved by hand on d2 for job B, before Crew's week came in.
    await saveProductionEntry(owner, { jobId: jobB, workDate: d2, hours: '2', headcount: '1' });
    fake.ready = true;
    fake.fail = false;
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('off by default: Crew job hours stay suggestions and no Log work line is written', async () => {
    fake.rows = approved();
    fake.weeks = week('approved');
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', created: 4, jobLines: null });
    expect((await lines()).filter((line) => line.source === 'crew')).toEqual([]);
    expect((await getCrewConnection(owner)).autoJobHours).toBe(false);
  }, 60_000);

  it('turned on: weeks approved before it are not filled in', async () => {
    await updateSettings(owner, { crewAutoJobHours: true });
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', created: 0, updated: 0 });
    expect(result.jobLines).toEqual({ created: 0, updated: 0, removed: 0, leftAlone: 1 });
    expect((await lines()).filter((line) => line.source === 'crew')).toEqual([]);
  }, 60_000);

  it('turned on: hours on a job reach that job, shared by minutes, and raise its labor cost', async () => {
    expect(await laborCents(jobA)).toBe(0);
    // The same week approved again in Crew after the switch went on.
    approvedSince = new Date(Date.now() + 2_000).toISOString();
    fake.rows = approved();
    const result = await runCrewSync(owner, 'manual');
    expect(result.status).toBe('ok');
    expect(result.jobLines).toEqual({ created: 2, updated: 0, removed: 0, leftAlone: 1 });
    const crew = (await lines()).filter((line) => line.source === 'crew');
    // Job A: P1 4.88 (overtime 0.75 + double time 0.13) plus P2 4.00. Job B: P1 3.25 (0.50 + 0.08).
    // P1's 1.62 not on a job, P2's 4.00 on another workspace's job and all of P3 stay off every job.
    expect(crew).toEqual(
      [
        { job_id: jobA, day: d1, hours: '8.88', ot: '0.88', people: '2.00', source: 'crew', version: 1 },
        { job_id: jobB, day: d1, hours: '3.25', ot: '0.58', people: '1.00', source: 'crew', version: 1 },
      ].sort((a, b) => a.job_id.localeCompare(b.job_id)),
    );
    expect(await laborCents(jobA)).toBeGreaterThan(0);
    expect(await laborCents(jobB)).toBeGreaterThan(0);
  }, 60_000);

  it('hours with no job stay off every job, and paid hours keep the whole day', async () => {
    const punchJobs = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.time_punches where org_id = $1 and source = 'crew' and job_id is not null`,
      [org.orgId],
    );
    expect(punchJobs[0]?.n).toBe(0);
    const [paid] = await org.query<{ hours: string }>(
      `select paid_hours::text as hours from pulse.paid_hours where org_id = $1 and work_date = $2::date and deleted_at is null`,
      [org.orgId, d1],
    );
    expect(paid?.hours).toBe('23.75');
    expect(await crewLine(cancelled, d1)).toBeUndefined();
  }, 60_000);

  it('never links a job of another workspace', async () => {
    const [count] = await other.query<{ n: number }>(
      `select count(*)::int as n from pulse.production_entries where job_id = $1 and deleted_at is null`,
      [foreignJob],
    );
    expect(count?.n).toBe(0);
    const [mine] = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.production_entries where org_id = $1 and job_id not in ($2, $3)`,
      [org.orgId, jobA, jobB],
    );
    expect(mine?.n).toBe(0);
  }, 60_000);

  it('never adds on top of a line a supervisor saved, and skips a closed month', async () => {
    const d2Lines = (await lines()).filter((line) => line.day === d2);
    expect(d2Lines).toEqual([
      { job_id: jobB, day: d2, hours: '2.00', ot: '0.00', people: '1.00', source: 'manual', version: 1 },
    ]);
    expect((await lines()).filter((line) => line.day === closedDay)).toEqual([]);
  }, 60_000);

  it('running again changes nothing', async () => {
    const before = await lines();
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', created: 0, updated: 0, removed: 0 });
    expect(result.jobLines).toEqual({ created: 0, updated: 0, removed: 0, leftAlone: 1 });
    expect(await lines()).toEqual(before);
  }, 60_000);

  it('follows a changed Crew day, but never a line a person changed', async () => {
    // A supervisor fixes job A's hours by hand; units typed on job B keep it the sync's own line.
    const a = (await crewLine(jobA, d1))!;
    await saveProductionEntry(owner, {
      id: a.id,
      version: a.version,
      jobId: jobA,
      workDate: d1,
      hours: '9.00',
    });
    const b = (await crewLine(jobB, d1))!;
    await saveProductionEntry(owner, {
      id: b.id,
      version: b.version,
      jobId: jobB,
      workDate: d1,
      unitsGood: '40',
    });
    fake.rows = approved().map((row) =>
      row.personId === P1 && row.workDate === d1
        ? crewDay(P1, '2001', d1, { regular: '8.00' }, 480, [
            { pulseJobId: jobA, minutes: 240 },
            { pulseJobId: jobB, minutes: 240 },
          ])
        : row,
    );
    const result = await runCrewSync(owner, 'manual');
    expect(result.jobLines).toEqual({ created: 0, updated: 1, removed: 0, leftAlone: 2 });
    const d1Lines = (await lines()).filter((line) => line.day === d1);
    expect(d1Lines.find((line) => line.job_id === jobA)).toMatchObject({ hours: '9.00' });
    expect(d1Lines.find((line) => line.job_id === jobB)).toMatchObject({ hours: '4.00', ot: '0.00' });
  }, 60_000);

  it('a reopened week takes the sync lines out; units a person typed stay', async () => {
    fake.rows = approved().filter((row) => row.workDate === closedDay);
    fake.weeks = week('reopened');
    const result = await runCrewSync(owner, 'manual');
    expect(result.jobLines).toMatchObject({ created: 0, removed: 1 });
    const d1Lines = (await lines()).filter((line) => line.day === d1);
    expect(d1Lines.find((line) => line.job_id === jobA)).toMatchObject({ hours: '9.00' });
    expect(d1Lines.find((line) => line.job_id === jobB)).toMatchObject({ hours: '0.00', people: null });
    const [units] = await org.query<{ units: string }>(
      `select units_good::text as units from pulse.production_entries where org_id = $1 and job_id = $2 and work_date = $3::date and deleted_at is null`,
      [org.orgId, jobB, d1],
    );
    expect(Number(units?.units)).toBe(40);
  }, 60_000);

  it('turned off: no new lines, and the lines already there stay as they are', async () => {
    await updateSettings(owner, { crewAutoJobHours: false });
    const before = await lines();
    fake.rows = approved();
    fake.weeks = week('approved');
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', jobLines: null });
    expect(await lines()).toEqual(before);
  }, 60_000);
});

describe.skipIf(!ready)('Crew job hours: a person keeps the day, deletes stick, nothing is lost', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let siteId: string;
  let J1: string;
  let J2: string;
  let J3: string;
  let J4: string;
  let C1: string;
  let C2: string;
  const [e1, e2, e3, e4, e5, e6, e7] = [day(30), day(29), day(28), day(27), day(26), day(25), day(24)];
  const person = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
  let crewRows: CrewApprovedHoursRow[] = [];
  const later = () => new Date(Date.now() + 2_000).toISOString();

  const crewDay = (
    n: number,
    workDate: string,
    regular: string,
    jobMinutes: { pulseJobId: string; minutes: number }[],
    options: { pulseLaborClassId?: string | null; approvedAt?: string } = {},
  ): CrewApprovedHoursRow => ({
    personId: person(n),
    number: `30${n}`,
    name: `Person 30${n}`,
    siteId: 'crew-site',
    siteCode: 'RV1',
    pulseSiteId: null,
    weekStart: workDate,
    workDate,
    laborClassId: options.pulseLaborClassId ? `crew-${options.pulseLaborClassId}` : null,
    laborClassCode: null,
    pulseLaborClassId: options.pulseLaborClassId ?? null,
    regularHours: regular,
    overtimeHours: '0.00',
    doubleTimeHours: '0.00',
    totalHours: regular,
    approvedAt: options.approvedAt ?? later(),
    segmentMinutes: jobMinutes.reduce((sum, item) => sum + item.minutes, 0),
    jobMinutes,
  });
  const sync = async () => {
    fake.rows = crewRows;
    fake.weeks = [];
    const result = await runCrewSync(owner, 'manual');
    expect(result.status).toBe('ok');
    return result;
  };
  const dayLines = (jobId: string, workDate: string) =>
    org.query<{ id: string; source: string; hours: string; shift: string; class: string | null }>(
      `select id, source, hours::text as hours, shift, labor_class_id as class from pulse.production_entries
        where org_id = $1 and job_id = $2 and work_date = $3::date and deleted_at is null order by source, shift`,
      [org.orgId, jobId, workDate],
    );
  const dayHours = async (jobId: string, workDate: string): Promise<number> =>
    (await dayLines(jobId, workDate)).reduce((sum, line) => sum + Number(line.hours), 0);
  const setSwitch = (on: boolean) => updateSettings(owner, { crewAutoJobHours: on });

  beforeAll(async () => {
    org = await createTestOrg('pulse-crew-review');
    owner = await org.member('owner', 'Review Owner');
    siteId = (
      await createSite(owner, { code: 'RV1', name: 'RV1', timezone: 'America/New_York', isDefault: true })
    ).id;
    await updateSettings(owner, { defaultLoadedRateCents: 3000 });
    C1 = (await createLaborClass(owner, { code: 'PK1', name: 'Packer one' })).id;
    C2 = (await createLaborClass(owner, { code: 'PK2', name: 'Packer two' })).id;
    const client = await createClient(owner, { name: 'Bayside Kits' });
    const job = async (name: string) =>
      (await createJob(owner, { name, clientId: client.id, status: 'active' })).id;
    [J1, J2, J3, J4] = [
      await job('Holiday sets'),
      await job('Trial packs'),
      await job('Old line'),
      await job('Gone order'),
    ];
    fake.ready = true;
    fake.fail = false;
    await setSwitch(true);
  }, 120_000);
  afterAll(async () => {
    fake.suggestions = null;
    await org?.destroy();
  });

  it('a hand line in another shift, added after the Crew line, takes the day: the Crew line goes', async () => {
    crewRows = [crewDay(1, e1, '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    expect((await sync()).jobLines).toMatchObject({ created: 1 });
    expect(await dayHours(J1, e1)).toBe(8);
    await saveProductionEntry(owner, { jobId: J1, workDate: e1, shift: 'night', hours: '3', headcount: '1' });
    const result = await sync();
    expect(result.jobLines).toMatchObject({ created: 0, removed: 1, leftAlone: 1 });
    expect(await dayLines(J1, e1)).toEqual([
      expect.objectContaining({ source: 'manual', shift: 'night', hours: '3.00' }),
    ]);
  }, 60_000);

  it('a hand line in another class or none (Use these hours with no class) is never added to', async () => {
    crewRows = [
      ...crewRows,
      crewDay(2, e2, '8.00', [{ pulseJobId: J2, minutes: 480 }], { pulseLaborClassId: C1 }),
    ];
    await sync();
    expect(await dayLines(J2, e2)).toEqual([
      expect.objectContaining({ source: 'crew', class: C1, hours: '8.00' }),
    ]);
    await saveProductionEntry(owner, {
      jobId: J2,
      workDate: e2,
      laborClassId: null,
      hours: '8',
      headcount: '1',
    });
    await sync();
    expect(await dayHours(J2, e2)).toBe(8);
    expect(await dayLines(J2, e2)).toEqual([expect.objectContaining({ source: 'manual', class: null })]);
    // Running again leaves it so.
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);

  it('Log work offers no "Use these hours" for a job whose day already has a Crew line', async () => {
    crewRows = [...crewRows, crewDay(3, e3, '6.00', [{ pulseJobId: J1, minutes: 360 }])];
    await sync();
    const suggestion = (jobId: string): CrewSuggestedJobHours => ({
      pulseJobId: jobId,
      pulseLaborClassId: null,
      laborHours: '6.00',
      people: 1,
      stillWorking: 0,
    });
    fake.suggestions = [suggestion(J1), suggestion(J2)];
    const grid = await getLogGrid(owner, { siteId, date: e3 });
    expect((grid.crewHours ?? []).map((item) => item.jobId)).toEqual([J2]);
  }, 60_000);

  it('a Crew line a person deleted stays deleted, and Undo still works', async () => {
    const [line] = await dayLines(J1, e3);
    await deleteProductionEntries(owner, [line!.id]);
    const result = await sync();
    expect(result.jobLines).toMatchObject({ created: 0 });
    expect(await dayLines(J1, e3)).toEqual([]);
    await restoreProductionEntries(owner, [line!.id]);
    expect(await dayLines(J1, e3)).toEqual([expect.objectContaining({ id: line!.id, hours: '6.00' })]);
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);

  it('archiving or cancelling a job keeps its Crew labor; only new lines are refused', async () => {
    crewRows = [
      ...crewRows,
      crewDay(4, e4, '8.00', [
        { pulseJobId: J3, minutes: 240 },
        { pulseJobId: J4, minutes: 240 },
      ]),
    ];
    await sync();
    const cost = async () => {
      const [row] = await org.query<{ cents: string }>(
        `select coalesce(sum(labor_cost_cents), 0)::text as cents from pulse.production_entries where org_id = $1 and job_id in ($2, $3) and deleted_at is null`,
        [org.orgId, J3, J4],
      );
      return Number(row?.cents ?? 0);
    };
    const before = await cost();
    expect(before).toBeGreaterThan(0);
    await org.query(`update pulse.jobs set archived_at = now() where id = $1`, [J3]);
    await org.query(`update pulse.jobs set status = 'cancelled' where id = $1`, [J4]);
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(await cost()).toBe(before);
    // Still kept in step with Crew, and a new day on the archived job gets no line.
    crewRows = crewRows.map((row) =>
      row.personId === person(4)
        ? crewDay(4, e4, '6.00', [
            { pulseJobId: J3, minutes: 240 },
            { pulseJobId: J4, minutes: 240 },
          ])
        : row,
    );
    crewRows = [...crewRows, crewDay(5, e5, '8.00', [{ pulseJobId: J3, minutes: 480 }])];
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 2, removed: 0 });
    expect(await dayHours(J3, e4)).toBe(3);
    expect(await dayHours(J4, e4)).toBe(3);
    expect(await dayLines(J3, e5)).toEqual([]);
  }, 60_000);

  it('switch off and on, then a class remap: the hours move to the new class, none lost', async () => {
    crewRows = [
      ...crewRows,
      crewDay(6, e6, '8.00', [{ pulseJobId: J2, minutes: 480 }], { pulseLaborClassId: C1 }),
    ];
    await sync();
    await setSwitch(false);
    await setSwitch(true);
    // Turned on again well after that week was approved in Crew.
    await org.query(
      `update pulse.settings set crew_auto_job_hours_since = now() + interval '1 hour' where org_id = $1`,
      [org.orgId],
    );
    crewRows = crewRows.map((row) =>
      row.personId === person(6)
        ? { ...row, laborClassId: `crew-${C2}`, pulseLaborClassId: C2, approvedAt: row.approvedAt }
        : row,
    );
    const result = await sync();
    expect(result.jobLines).toMatchObject({ created: 1, removed: 1 });
    expect(await dayLines(J2, e6)).toEqual([
      expect.objectContaining({ source: 'crew', class: C2, hours: '8.00' }),
    ]);
    // Back to a switch turned on now, for the tests after this one.
    await setSwitch(false);
    await setSwitch(true);
  }, 60_000);

  it('off, on, off, on with the week reopened and approved again: one line, no hours lost', async () => {
    crewRows = [...crewRows, crewDay(7, e7, '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    await sync();
    const [first] = await dayLines(J1, e7);
    expect(first).toMatchObject({ source: 'crew', hours: '8.00' });
    await setSwitch(false);
    const approved = crewRows.find((row) => row.personId === person(7))!;
    crewRows = crewRows.filter((row) => row.personId !== person(7)); // reopened in Crew
    await sync();
    expect(await dayHours(J1, e7)).toBe(8); // off: the line stays as it is
    await setSwitch(true);
    expect((await sync()).jobLines).toMatchObject({ removed: 1 });
    expect(await dayLines(J1, e7)).toEqual([]);
    await setSwitch(false);
    crewRows = [...crewRows, { ...approved, approvedAt: new Date().toISOString() }]; // approved again while off
    await sync();
    await setSwitch(true);
    await sync();
    expect(await dayLines(J1, e7)).toEqual([expect.objectContaining({ id: first!.id, hours: '8.00' })]);
    const [all] = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.production_entries where org_id = $1 and job_id = $2 and work_date = $3::date`,
      [org.orgId, J1, e7],
    );
    expect(all?.n).toBe(1);
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
  }, 60_000);

  const wmsLine = async (jobId: string, workDate: string, laborClassId: string | null): Promise<string> => {
    const [row] = await org.query<{ id: string }>(
      `insert into pulse.production_entries (org_id, job_id, site_id, work_date, shift, labor_class_id, units_good, hours, hours_confirmed,
                                             source, source_ref, created_by, updated_by)
       values ($1, $2, $3, $4::date, 'day', $5, 120, 0, false, 'wms', $6, $7, $7) returning id`,
      [org.orgId, jobId, siteId, workDate, laborClassId, `wms:build:${jobId}:${workDate}`, owner.userId],
    );
    return row!.id;
  };
  const [e8, e9, e10, e11] = [day(23), day(22), day(21), day(20)];

  it('a warehouse build line with units and no hours does not take the day: the Crew line sits next to it', async () => {
    const wms = await wmsLine(J1, e8, C1);
    crewRows = [...crewRows, crewDay(8, e8, '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    expect((await sync()).jobLines).toMatchObject({ created: 1, removed: 0 });
    expect(await dayLines(J1, e8)).toEqual([
      expect.objectContaining({ source: 'crew', class: null, hours: '8.00' }),
      expect.objectContaining({ id: wms, source: 'wms', class: C1, hours: '0.00' }),
    ]);
    // Running again keeps both; the sync never writes into the warehouse line.
    expect((await sync()).jobLines).toMatchObject({ created: 0, updated: 0, removed: 0 });
    const [units] = await org.query<{ units: string }>(
      `select units_good::text as units from pulse.production_entries where id = $1`,
      [wms],
    );
    expect(Number(units?.units)).toBe(120);
  }, 60_000);

  it('a typed line with units only on the very key the Crew line needs: nothing written, the run still ends ok', async () => {
    await saveProductionEntry(owner, { jobId: J2, workDate: e9, unitsGood: '50', hours: '0' });
    crewRows = [...crewRows, crewDay(9, e9, '8.00', [{ pulseJobId: J2, minutes: 480 }])];
    const result = await sync();
    expect(result.jobLines).toMatchObject({ created: 0 });
    expect(await dayLines(J2, e9)).toEqual([expect.objectContaining({ source: 'manual', hours: '0.00' })]);
  }, 60_000);

  it('a warehouse build line on the very key the Crew line needs gets the Crew labor filled in', async () => {
    const wms = await wmsLine(J1, day(19), null);
    crewRows = [...crewRows, crewDay(12, day(19), '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    expect((await sync()).jobLines).toMatchObject({ created: 1 });
    expect(await dayLines(J1, day(19))).toEqual([
      expect.objectContaining({ id: wms, source: 'wms', hours: '8.00' }),
    ]);
  }, 60_000);

  it('a warehouse build line a person filled with hours takes the day: the Crew line goes', async () => {
    const wms = await wmsLine(J1, e10, C1);
    crewRows = [...crewRows, crewDay(10, e10, '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    expect((await sync()).jobLines).toMatchObject({ created: 1 });
    await saveProductionEntry(owner, {
      id: wms,
      jobId: J1,
      workDate: e10,
      laborClassId: C1,
      hours: '6',
      headcount: '2',
    });
    expect((await sync()).jobLines).toMatchObject({ created: 0, removed: 1 });
    expect(await dayLines(J1, e10)).toEqual([
      expect.objectContaining({ id: wms, source: 'wms', hours: '6.00' }),
    ]);
  }, 60_000);

  it('a line the sync took out, brought back and deleted again by a person stays deleted', async () => {
    crewRows = [...crewRows, crewDay(11, e11, '8.00', [{ pulseJobId: J2, minutes: 480 }])];
    await sync();
    const [line] = await dayLines(J2, e11);
    expect(line).toMatchObject({ source: 'crew', hours: '8.00' });
    const approved = crewRows.find((row) => row.personId === person(11))!;
    crewRows = crewRows.filter((row) => row.personId !== person(11)); // reopened in Crew
    expect((await sync()).jobLines).toMatchObject({ removed: 1 });
    await restoreProductionEntries(owner, [line!.id]);
    await deleteProductionEntries(owner, [line!.id]);
    crewRows = [...crewRows, approved]; // approved again
    expect((await sync()).jobLines).toMatchObject({ created: 0 });
    expect(await dayLines(J2, e11)).toEqual([]);
  }, 60_000);

  it('"Use these hours" shows again once the Crew line holds no labor', async () => {
    const date = day(18);
    crewRows = [...crewRows, crewDay(13, date, '8.00', [{ pulseJobId: J2, minutes: 480 }])];
    await sync();
    const [line] = await dayLines(J2, date);
    await org.query(`update pulse.production_entries set units_good = 30 where id = $1`, [line!.id]);
    fake.suggestions = [
      { pulseJobId: J2, pulseLaborClassId: null, laborHours: '8.00', people: 1, stillWorking: 0 },
    ];
    const chip = async () =>
      ((await getLogGrid(owner, { siteId, date })).crewHours ?? []).map((item) => item.jobId);
    expect(await chip()).toEqual([]);
    crewRows = crewRows.filter((row) => row.personId !== person(13)); // reopened in Crew
    expect((await sync()).jobLines).toMatchObject({ removed: 1 });
    expect(await dayLines(J2, date)).toEqual([expect.objectContaining({ id: line!.id, hours: '0.00' })]);
    expect(await chip()).toEqual([J2]);
  }, 60_000);

  it('a warehouse placeholder whose labor a person once set is not filled, even at 0', async () => {
    const date = day(17);
    const wms = await wmsLine(J1, date, null);
    await org.query(
      `update pulse.production_entries set meta = jsonb_set(meta, '{locked_fields}', '["hours"]'::jsonb) where id = $1`,
      [wms],
    );
    crewRows = [...crewRows, crewDay(14, date, '8.00', [{ pulseJobId: J1, minutes: 480 }])];
    const result = await sync();
    expect(result.jobLines).toMatchObject({ created: 0 });
    expect(result.jobLines?.leftAlone).toBeGreaterThan(0);
    expect(await dayLines(J1, date)).toEqual([
      expect.objectContaining({ id: wms, source: 'wms', hours: '0.00' }),
    ]);
  }, 60_000);

  it('a manager cannot change the switch; the server refuses', async () => {
    const manager = await org.member('member', 'Floor Manager');
    await setMemberRole(owner, manager.userId, { role: 'manager' });
    await expect(updateSettings(manager, { crewAutoJobHours: false })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const [row] = await org.query<{ on: boolean }>(
      `select crew_auto_job_hours as on from pulse.settings where org_id = $1`,
      [org.orgId],
    );
    expect(row?.on).toBe(true);
  }, 60_000);
});

/**
 * Approved Crew hours as paid hours (docs/crew/SPEC.md 8.2 flow out 1, 13 "Pulse reader"): an approved
 * week comes in, a reopened week goes out, a closed Pulse month is skipped, and running twice changes
 * nothing. The Crew reader is replaced with a fake that answers in the bridge's shape (the bridge's own
 * database test proves those numbers equal the timesheet); the Pulse side runs for real on a throwaway
 * org. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CrewApprovedHours, CrewApprovedHoursRow, CrewWeekState } from '@kitstak/crew-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const fake = vi.hoisted(() => ({
  rows: [] as CrewApprovedHoursRow[],
  weeks: [] as CrewWeekState[],
  fail: false,
  ready: true,
}));

vi.mock('@/server/integrations/crew', () => ({
  crewReady: async () => fake.ready,
  crewApprovedHours: async (): Promise<CrewApprovedHours> =>
    fake.fail
      ? { available: false, reason: 'failed' }
      : { available: true, rows: fake.rows, weeks: fake.weeks },
  crewSuggestedHours: async () => ({
    available: true,
    rows: [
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

const { createSite, runCrewSync, getCrewConnection, crewJobSuggestions, savePunches } =
  await import('./test-exports');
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
    const result = await runCrewSync(owner, 'manual');
    expect(result).toMatchObject({ status: 'ok', created: 3, updated: 0, removed: 0, skippedClosed: 1 });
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

  it('a typed punch never takes over Crew hours, and a Crew punch cannot be edited in Pulse', async () => {
    const [crewRow] = await org.query<{ id: string; version: number }>(
      `select id, version from pulse.time_punches where org_id = $1 and source = 'crew' and deleted_at is null limit 1`,
      [org.orgId],
    );
    await expect(
      savePunches(owner, [
        {
          id: crewRow!.id,
          version: crewRow!.version,
          workDate: thisWeek[0]!,
          employeeCode: '1001',
          hours: '1',
        },
      ]),
    ).rejects.toThrow(/KitStak Crew/);
    const typed = await savePunches(owner, [
      { siteId, workDate: thisWeek[0]!, employeeCode: '1001', hours: '2' },
    ]);
    expect(typed.created).toBe(1);
    expect((await punches()).filter((item) => item.code === '1001' && item.day === thisWeek[0])).toEqual([
      { ref: `crew:${P1}:${thisWeek[0]}:none`, code: '1001', hours: '9.75', ot: '1.75', day: thisWeek[0] },
    ]);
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

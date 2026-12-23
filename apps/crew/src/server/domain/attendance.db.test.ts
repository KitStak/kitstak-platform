/**
 * Phase 5 against the local database (docs/crew/SPEC.md 4.7, 4.8, 12 Phase 5 and 13): lates, an early
 * out and a no call no show are found by the day rollover, not when the punches are saved; the grace
 * edge (5:59 late is on time); approved time off removes the event; a fix on a worked day changes the
 * record at once; a voided event is never made again; called out stops a no call no show; "I will miss my
 * shift" tells the supervisor; a balance import and a used request add up (40.00 h, two 8 hour days,
 * 24.00 h left) and a cancel gives the hours back; approved time off reaches the time card, the timesheet
 * and the payroll file as hours per paid type; an approved week refuses time off changes; the schedule
 * warns about time off and asks for a reason; leads and viewers never read attendance or time off types.
 * Runs with the database guard on. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { readBalanceFile } from '@/lib/csv';
import { hours100Text } from '@/lib/time/hours';
import { weekStartOf, zonedToUtc } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { approveWeek, readTimesheet } from './approvals';
import {
  excuseEvent,
  markCalledOut,
  readAttendance,
  readPersonAttendance,
  reportMissedShift,
  voidEvent,
} from './attendance';
import { recomputeAttendanceDay, rolloverDue, rolloverSite } from './attendance-engine';
import { createPayrollExport, previewPayrollExport } from './payroll-export';
import { createPerson } from './people';
import { editPunch } from './punch-edits';
import { publishWeek } from './publish';
import { recordPunch } from './punches';
import { setMemberRole } from './roles';
import { assignPerson, createShift, unassignPerson } from './schedule';
import { ensureSetup } from './settings';
import { createSite } from './sites';
import { readTodayBoard } from './today-board';
import { readTimeCard } from './time-card-view';
import { cancelTimeOff, decideTimeOff, previewTimeOff, requestTimeOff } from './time-off';
import {
  checkBalanceImport,
  commitBalanceImport,
  listTimeOffTypes,
  setBalance,
  undoBalanceImport,
} from './time-off-balances';
import { readMyTimeOff, readPersonTimeOff, readTimeOffPage } from './time-off-reads';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

describe.skipIf(!ready)('Crew Phase 5: attendance and time off', { timeout: 180_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let payroll: DomainContext;
  let lead: DomainContext;
  let worker: DomainContext;
  let site: string;
  const ids: Record<string, string> = {};
  const today = todayInZone(TZ);
  /** Two weeks ago, Sunday: a week that is over. */
  const W = addDays(weekStartOf(today, 0), -14);
  const MON = addDays(W, 1);
  const TUE = addDays(W, 2);
  /** A week not scheduled yet, three weeks out. */
  const FUTURE = addDays(weekStartOf(today, 0), 21);
  const at = (date: string, time: string) => zonedToUtc(date, time, TZ);
  const punch = (personId: string, kind: 'in' | 'out', when: Date) =>
    withOrg(owner.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, owner.orgId, {
          personId,
          siteId: site,
          kind,
          at: when,
          source: 'web',
          createdBy: supervisor.userId,
        }),
      ),
    );
  const rollover = (from: string) =>
    withOrg(owner.orgId, () => db.transaction((tx) => rolloverSite(tx, owner.orgId, site, { from })));
  const liveEvents = () =>
    org.query<{
      person_id: string;
      kind: string;
      minutes: number | null;
      work_date: string;
      excused: boolean;
      voided_at: Date | null;
      id: string;
      version: number;
    }>(
      "select id, person_id, kind, minutes, to_char(work_date, 'YYYY-MM-DD') as work_date, excused, voided_at, version from crew.attendance_events where org_id = $1 and deleted_at is null order by work_date, kind",
      [org.orgId],
    );
  const eventOf = async (key: string, kind: string) =>
    (await liveEvents()).find((row) => row.person_id === ids[key] && row.kind === kind);
  const shiftOn = async (date: string, keys: readonly string[], start = '07:00', end = '15:30') => {
    const shift = await createShift(owner, {
      siteId: site,
      workDate: date,
      startTime: start,
      endTime: end,
      unpaidBreakMinutes: 30,
      headcount: keys.length,
    });
    for (const key of keys)
      await assignPerson(owner, { shiftId: shift.id, personId: ids[key]!, overrideReason: 'test setup' });
    return shift.id;
  };
  const typeId = async (code: string) =>
    (await listTimeOffTypes(owner)).find((type) => type.code === code)!.id;

  beforeAll(async () => {
    org = await createTestOrg('crew-attendance');
    owner = await org.member('owner', 'Att Owner');
    supervisor = await org.member('member', 'Sue Supervisor');
    payroll = await org.member('member', 'Pay Roll');
    lead = await org.member('member', 'Lou Lead');
    worker = await org.member('member', 'Wes Worker');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: payroll.userId, role: 'payroll' });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    // Gus is the lead's own person (Ana is in his crew); Wes is linked to the worker login.
    ids.g = (
      await createPerson(owner, {
        number: '5007',
        firstName: 'Gus',
        lastName: 'Tester',
        homeSiteId: site,
        userId: lead.userId,
      })
    ).id;
    ids.w = (
      await createPerson(owner, {
        number: '5009',
        firstName: 'Wes',
        lastName: 'Tester',
        homeSiteId: site,
        userId: worker.userId,
      })
    ).id;
    for (const [key, number, first] of [
      ['a', '5001', 'Ana'],
      ['b', '5002', 'Bo'],
      ['c', '5003', 'Cy'],
      ['d', '5004', 'Di'],
      ['e', '5005', 'Ed'],
      ['f', '5006', 'Fay'],
    ] as const) {
      ids[key] = (
        await createPerson(owner, {
          number,
          firstName: first,
          lastName: 'Tester',
          homeSiteId: site,
          leadPersonId: key === 'a' ? ids.g : null,
        })
      ).id;
    }
    await shiftOn(MON, ['a', 'b', 'c', 'd', 'e', 'f']);
    await shiftOn(TUE, ['g', 'w']);
    await publishWeek(owner, { siteId: site, weekStart: W, email: false });
    // Ana 6 minutes late; Bo 5:59 late and out 5:30 early (both on time with 5 minute grace); Cy leaves 45 minutes early;
    // Di never comes (no call no show); Ed never comes but has time off; Fay never comes (time off approved later).
    await punch(ids.a!, 'in', at(MON, '07:06'));
    await punch(ids.a!, 'out', at(MON, '15:30'));
    await punch(ids.b!, 'in', new Date(at(MON, '07:05').getTime() + 59_000));
    await punch(ids.b!, 'out', new Date(at(MON, '15:24').getTime() + 30_000));
    await punch(ids.c!, 'in', at(MON, '07:00'));
    await punch(ids.c!, 'out', at(MON, '14:45'));
    await punch(ids.w!, 'in', at(TUE, '06:58'));
    await punch(ids.w!, 'out', at(TUE, '15:31'));
    await requestTimeOff(supervisor, {
      personId: ids.e!,
      typeId: await typeId('PTO'),
      startDate: MON,
      endDate: MON,
      approveNow: true,
      clearShifts: false,
    });
  }, 240_000);

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  it('saving punches finds nothing: the events wait for the day rollover', async () => {
    expect(await liveEvents()).toEqual([]);
  });

  it('the rollover finds the late, the early out and the no call no show, with the grace edge', async () => {
    const result = await rollover(W);
    expect(result.through).toBe(addDays(today, -1));
    const events = await liveEvents();
    const by = (key: string) =>
      events.filter((row) => row.person_id === ids[key]).map((row) => `${row.kind}:${row.minutes ?? ''}`);
    expect(by('a')).toEqual(['late:6']);
    expect(by('b')).toEqual([]);
    expect(by('c')).toEqual(['early_out:45']);
    expect(by('d')).toEqual(['no_call_no_show:']);
    expect(by('e')).toEqual([]);
    expect(by('f')).toEqual(['no_call_no_show:']);
    expect(by('g')).toEqual(['no_call_no_show:']);
    expect(by('w')).toEqual([]);
  });

  it('running the rollover again changes nothing', async () => {
    const before = (await liveEvents()).map((row) => row.id).sort();
    const again = await rollover(W);
    expect(again.added).toBe(0);
    expect((await liveEvents()).map((row) => row.id).sort()).toEqual(before);
  });

  it('a fix on a worked day changes the record at once (the clock in Di forgot)', async () => {
    await editPunch(supervisor, {
      personId: ids.d!,
      workDate: MON,
      action: 'add',
      kind: 'in',
      time: '07:20',
      reasonCode: 'forgot_in',
      reason: 'The lead saw Di arrive at 7:20.',
    });
    await editPunch(supervisor, {
      personId: ids.d!,
      workDate: MON,
      action: 'add',
      kind: 'out',
      time: '15:30',
      reasonCode: 'forgot_out',
      reason: 'Left with the crew at 3:30.',
    });
    expect(await eventOf('d', 'no_call_no_show')).toBeUndefined();
    expect((await eventOf('d', 'late'))?.minutes).toBe(20);
  });

  it('approved time off removes the event', async () => {
    expect(await eventOf('f', 'no_call_no_show')).toBeDefined();
    await requestTimeOff(supervisor, {
      personId: ids.f!,
      typeId: await typeId('SICK'),
      startDate: MON,
      endDate: MON,
      reason: 'Called in sick, doctor note',
      approveNow: true,
    });
    expect(await eventOf('f', 'no_call_no_show')).toBeUndefined();
    const dto = await readAttendance(supervisor, { from: W, to: addDays(W, 6) });
    expect(dto.events.some((event) => event.personId === ids.f)).toBe(false);
  });

  it('called out stops a no call no show, and removing it brings it back', async () => {
    await markCalledOut(supervisor, { personId: ids.g!, workDate: TUE, note: 'Texted at 5:40 AM, sick' });
    expect(await eventOf('g', 'no_call_no_show')).toBeUndefined();
    expect(await eventOf('g', 'called_out')).toBeDefined();
    await expect(markCalledOut(supervisor, { personId: ids.g!, workDate: TUE })).rejects.toThrow(
      /already marked/,
    );
    const called = (await eventOf('g', 'called_out'))!;
    await voidEvent(supervisor, {
      eventId: called.id,
      reason: 'Wrong person, it was Gus Sr.',
      version: called.version,
    });
    expect(await eventOf('g', 'no_call_no_show')).toBeDefined();
  });

  it('a schedule change sent for a day the rollover already worked works that day again', async () => {
    // Wednesday was rolled over with nobody on it. A shift for Bo is added and sent: his no call no show shows at once.
    const WED = addDays(W, 3);
    const shift = await shiftOn(WED, ['b']);
    expect(await eventOf('b', 'no_call_no_show')).toBeUndefined();
    await publishWeek(owner, { siteId: site, weekStart: W, email: false });
    expect(await eventOf('b', 'no_call_no_show')).toBeDefined();
    // The supervisor takes Bo off that shift and sends the change: the no call no show is gone for good.
    const [assignment] = await org.query<{ id: string }>(
      'select id from crew.shift_assignments where org_id = $1 and shift_id = $2 and person_id = $3 and deleted_at is null',
      [org.orgId, shift, ids.b],
    );
    await unassignPerson(owner, assignment!.id);
    expect(await eventOf('b', 'no_call_no_show')).toBeDefined();
    await publishWeek(owner, { siteId: site, weekStart: W, email: false });
    expect(await eventOf('b', 'no_call_no_show')).toBeUndefined();
    // Other people's records that day and earlier are untouched by the send.
    expect(await eventOf('g', 'no_call_no_show')).toBeDefined();
    expect((await eventOf('c', 'early_out'))?.minutes).toBe(45);
    // The rollover running again does not bring it back.
    await rollover(W);
    expect(await eventOf('b', 'no_call_no_show')).toBeUndefined();
  });

  it('excuse keeps the event and stops it counting; a voided event is never made again', async () => {
    const late = (await eventOf('a', 'late'))!;
    await expect(excuseEvent(supervisor, { eventId: late.id, excused: true, reason: 'x' })).rejects.toThrow(
      /say why/i,
    );
    await excuseEvent(supervisor, {
      eventId: late.id,
      excused: true,
      reason: 'Bus broke down, she called ahead',
      version: late.version,
    });
    const dto = await readAttendance(supervisor, { from: W, to: addDays(W, 6) });
    expect(dto.totals.late).toBe(1); // Di's 20 minute late from the fix; Ana's is excused.
    expect(dto.counts.find((count) => count.personId === ids.a)).toBeUndefined();
    const excused = await readAttendance(supervisor, { from: W, to: addDays(W, 6), state: 'excused' });
    expect(excused.events.map((event) => event.personId)).toEqual([ids.a]);

    const early = (await eventOf('c', 'early_out'))!;
    await voidEvent(supervisor, {
      eventId: early.id,
      reason: 'The tablet clock was wrong that day.',
      version: early.version,
    });
    await rollover(W);
    const rows = await org.query<{ n: number }>(
      "select count(*)::int as n from crew.attendance_events where org_id = $1 and person_id = $2 and kind = 'early_out'",
      [org.orgId, ids.c],
    );
    expect(rows[0]!.n).toBe(1);
    const voided = await readAttendance(supervisor, { from: W, to: addDays(W, 6), state: 'voided' });
    expect(voided.events.map((event) => event.personId)).toContain(ids.c);
  });

  it('the person tab and the counts agree, and the activity log keeps every change', async () => {
    const tab = await readPersonAttendance(supervisor, ids.a!);
    expect(tab.events).toHaveLength(1);
    expect(tab.events[0]!.excused).toBe(true);
    const log = await org.query<{ verb: string }>(
      "select verb from crew.activity where org_id = $1 and verb like 'attendance.%' order by created_at",
      [org.orgId],
    );
    expect(log.map((row) => row.verb)).toEqual([
      'attendance.called_out',
      'attendance.voided',
      'attendance.excused',
      'attendance.voided',
    ]);
  });

  it('a balance import and a used request add up, and a cancel gives the hours back', async () => {
    const pto = await typeId('PTO');
    const check = await checkBalanceImport(payroll, [
      { number: '5009', type: 'PTO', hours: '40' },
      { number: '5009', type: 'sick', hours: '24', mode: 'set' },
      { number: '9999', type: 'PTO', hours: '8' },
      { number: '5009', type: 'UNPAID', hours: '8' },
    ]);
    expect(check.ok).toBe(2);
    expect(check.errors).toBe(2);
    expect(check.rows[2]!.error).toMatch(/No person has the number 9999/);
    expect(check.rows[3]!.error).toMatch(/does not use a balance/);
    await expect(
      checkBalanceImport(supervisor, [{ number: '5009', type: 'PTO', hours: '40' }]),
    ).rejects.toThrow();
    const saved = await commitBalanceImport(payroll, {
      rows: check.rows.map((row) => ({
        number: row.number,
        type: row.typeName ?? 'x',
        hours: row.asOfAfter !== null ? String(row.asOfAfter / 60) : '1',
      })),
      fileName: 'balances.csv',
    });
    expect(saved.saved).toBe(2);

    // Wes asks for Monday and Tuesday of a week not scheduled yet: two 8 hour days.
    const start = addDays(FUTURE, 1);
    const preview = await previewTimeOff(worker, {
      typeId: pto,
      startDate: start,
      endDate: addDays(start, 1),
    });
    expect(preview.totalMinutes).toBe(960);
    expect(preview.balanceBefore).toBe(2400);
    expect(preview.balanceAfter).toBe(1440);
    const asked = await requestTimeOff(worker, {
      typeId: pto,
      startDate: start,
      endDate: addDays(start, 1),
      reason: 'Family trip',
    });
    expect(asked.status).toBe('pending');
    await expect(
      requestTimeOff(worker, { typeId: pto, startDate: addDays(start, 1), endDate: addDays(start, 1) }),
    ).rejects.toThrow(/already asked/);
    const notice = await org.query<{ kind: string }>(
      "select kind from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'time_off_asked'",
      [org.orgId, supervisor.userId],
    );
    expect(notice).toHaveLength(1);
    await expect(decideTimeOff(worker, { requestId: asked.id, approve: true })).rejects.toThrow();
    await decideTimeOff(supervisor, { requestId: asked.id, approve: true });
    const mine = await readMyTimeOff(worker);
    expect(mine.balances.find((balance) => balance.typeId === pto)!.minutes).toBe(1440);
    expect(mine.requests[0]!.status).toBe('approved');
    expect(mine.ledger.filter((entry) => entry.reason === 'used').map((entry) => entry.minutes)).toEqual([
      -480, -480,
    ]);
    const approvedNotice = await org.query<{ kind: string }>(
      "select kind from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'time_off_approved'",
      [org.orgId, worker.userId],
    );
    expect(approvedNotice).toHaveLength(1);

    await cancelTimeOff(worker, { requestId: asked.id });
    const back = await readMyTimeOff(worker);
    expect(back.balances.find((balance) => balance.typeId === pto)!.minutes).toBe(2400);

    // Set and adjust write the difference; undo removes the import rows.
    await setBalance(payroll, { personId: ids.w!, typeId: pto, mode: 'set', hours: 30 });
    await setBalance(payroll, { personId: ids.w!, typeId: pto, mode: 'adjust', hours: -2.5 });
    expect(
      (await readPersonTimeOff(payroll, ids.w!)).balances.find((balance) => balance.typeId === pto)!.minutes,
    ).toBe(1650);
    await undoBalanceImport(payroll, saved.importRef);
    expect(
      (await readPersonTimeOff(payroll, ids.w!)).balances.find((balance) => balance.typeId === pto)!.minutes,
    ).toBe(1650 - 2400);
    await expect(
      setBalance(supervisor, { personId: ids.w!, typeId: pto, mode: 'set', hours: 8 }),
    ).rejects.toThrow();
  });

  it('a decline needs a reason and tells the person', async () => {
    const start = addDays(FUTURE, 8);
    const asked = await requestTimeOff(worker, {
      typeId: await typeId('UNPAID'),
      startDate: start,
      endDate: start,
    });
    await expect(decideTimeOff(supervisor, { requestId: asked.id, approve: false })).rejects.toThrow(/why/i);
    await decideTimeOff(supervisor, {
      requestId: asked.id,
      approve: false,
      note: 'Inventory count that day, please pick another',
    });
    const rows = await org.query<{ kind: string }>(
      "select kind from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'time_off_declined'",
      [org.orgId, worker.userId],
    );
    expect(rows).toHaveLength(1);
  });

  it('approved time off reaches the time card, the timesheet and the payroll file as hours per paid type', async () => {
    const day = await org.query<{ worked_minutes: number; time_off_minutes: Record<string, number> }>(
      'select worked_minutes, time_off_minutes from crew.time_days where org_id = $1 and person_id = $2 and work_date = $3',
      [org.orgId, ids.f, MON],
    );
    expect(day[0]).toEqual({ worked_minutes: 0, time_off_minutes: { SICK: 480 } });
    const sheet = await readTimesheet(owner, { siteId: site, week: W });
    const fay = sheet.rows.find((row) => row.personId === ids.f)!;
    expect(fay.timeOff100).toBe(800);
    expect(fay.total100).toBe(800);
    expect(fay.days[1]!.timeOffLabel).toBe('Sick');
    expect(sheet.totals.total100).toBe(sheet.rows.reduce((sum, row) => sum + row.total100, 0));
    await approveWeek(supervisor, {
      siteId: site,
      weekStart: W,
      accepted: sheet.warnings.map((issue) => ({ personId: issue.personId, workDate: issue.workDate })),
    });
    const preview = await previewPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_week',
    });
    expect(preview.columns).toContain('pto_hours');
    expect(preview.columns).toContain('sick_hours');
    expect(preview.columns).not.toContain('unpaid_hours');
    const at = (name: string) => preview.columns.indexOf(name);
    const fayRow = preview.rows.find((row) => row[at('employee_number')] === '5006')!;
    expect(fayRow[at('sick_hours')]).toBe('8.00');
    expect(fayRow[at('total_hours')]).toBe('8.00');
    const edRow = preview.rows.find((row) => row[at('employee_number')] === '5005')!;
    expect(edRow[at('pto_hours')]).toBe('8.00');
    const file = await createPayrollExport(payroll, {
      weeks: [{ siteId: site, weekStart: W }],
      layout: 'generic_week',
    });
    expect(file.total).toBe(hours100Text(sheet.totals.total100));
  });

  it('an approved week refuses time off changes until payroll reopens it', async () => {
    const request = (await readPersonTimeOff(supervisor, ids.f!)).requests[0]!;
    await expect(
      cancelTimeOff(supervisor, { requestId: request.id, reason: 'Was not sick after all' }),
    ).rejects.toThrow(/approved for payroll/);
    await expect(
      requestTimeOff(supervisor, {
        personId: ids.b!,
        typeId: await typeId('PTO'),
        startDate: TUE,
        endDate: TUE,
        approveNow: true,
      }),
    ).rejects.toThrow(/approved for payroll/);
  });

  it('the schedule warns about approved time off and asks for a reason', async () => {
    const start = addDays(FUTURE, 15);
    await requestTimeOff(supervisor, {
      personId: ids.b!,
      typeId: await typeId('PTO'),
      startDate: start,
      endDate: start,
      approveNow: true,
    });
    const shift = await createShift(owner, {
      siteId: site,
      workDate: start,
      startTime: '07:00',
      endTime: '15:30',
      unpaidBreakMinutes: 30,
      headcount: 2,
    });
    await expect(assignPerson(owner, { shiftId: shift.id, personId: ids.b! })).rejects.toThrow(/time off/i);
    const made = await assignPerson(owner, {
      shiftId: shift.id,
      personId: ids.b!,
      overrideReason: 'Bo offered to come in',
    });
    expect(made.warnings.map((warning) => warning.kind)).toContain('time_off');
  });

  it('approving with "take them off the shifts" opens the slots', async () => {
    const start = addDays(FUTURE, 16);
    const shift = await createShift(owner, {
      siteId: site,
      workDate: start,
      startTime: '07:00',
      endTime: '15:30',
      unpaidBreakMinutes: 30,
      headcount: 1,
    });
    await assignPerson(owner, { shiftId: shift.id, personId: ids.c! });
    const asked = await requestTimeOff(supervisor, {
      personId: ids.c!,
      typeId: await typeId('PTO'),
      startDate: start,
      endDate: start,
    });
    const page = await readTimeOffPage(supervisor, {});
    expect(page.pending.find((request) => request.id === asked.id)!.shifts).toHaveLength(1);
    const decided = await decideTimeOff(supervisor, {
      requestId: asked.id,
      approve: true,
      clearShifts: true,
    });
    expect(decided.clearedShifts).toBe(1);
    const left = await org.query<{ n: number }>(
      'select count(*)::int as n from crew.shift_assignments where org_id = $1 and shift_id = $2 and deleted_at is null',
      [org.orgId, shift.id],
    );
    expect(left[0]!.n).toBe(0);
  });

  it('"I will miss my shift" writes called out and tells the supervisor, before the shift only', async () => {
    const next = addDays(weekStartOf(today, 0), 7);
    const shift = await shiftOn(addDays(next, 2), ['w']);
    await publishWeek(owner, { siteId: site, weekStart: next, email: false });
    await reportMissedShift(worker, { shiftId: shift, note: 'Dentist' });
    const rows = await org.query<{ kind: string; params: { name: string } }>(
      "select kind, params from core.notification_items where app = 'crew' and org_id = $1 and user_id = $2 and kind = 'called_out'",
      [org.orgId, supervisor.userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.params.name).toBe('Wes Tester');
    await expect(reportMissedShift(worker, { shiftId: shift })).rejects.toThrow(/already marked/);
  });

  it('leads and viewers never read attendance or time off details; the today board says Out only', async () => {
    await expect(readAttendance(lead, {})).rejects.toThrow();
    await expect(readPersonTimeOff(lead, ids.f!)).rejects.toThrow();
    await expect(readTimeOffPage(lead, {})).rejects.toThrow();
    // Today: Bo out on approved time off (with a shift), seen by the lead as "Out" and by the supervisor with the type.
    await requestTimeOff(supervisor, {
      personId: ids.a!,
      typeId: await typeId('SICK'),
      startDate: today,
      endDate: today,
      approveNow: true,
    });
    const shift = await shiftOn(today, ['a'], '00:05', '23:55');
    await publishWeek(owner, { siteId: site, weekStart: weekStartOf(today, 0), email: false });
    const sup = (await readTodayBoard(supervisor))[0]!;
    expect(sup.out.find((person) => person.personId === ids.a)?.outText).toBe('Sick');
    const board = (await readTodayBoard(lead))[0]!;
    expect(board.out.find((person) => person.personId === ids.a)?.outText).toBe('Out');
    expect(board.canCallOut).toBe(false);
    expect(JSON.stringify(board)).not.toMatch(/Sick|Called out/);
    void shift;
  });

  it('the rollover is due after 3:00 AM site time when yesterday is not worked yet', () => {
    const at3 = zonedToUtc('2026-12-02', '03:05', TZ);
    const at2 = zonedToUtc('2026-12-02', '02:55', TZ);
    expect(rolloverDue(TZ, '2026-11-30', at3)).toBe(true);
    expect(rolloverDue(TZ, '2026-11-30', at2)).toBe(false);
    expect(rolloverDue(TZ, '2026-12-01', at3)).toBe(false);
    expect(rolloverDue(TZ, null, at3)).toBe(true);
  });

  it('recomputing a day with no shifts is a quiet no op', async () => {
    const result = await withOrg(owner.orgId, () =>
      db.transaction((tx) => recomputeAttendanceDay(tx, owner.orgId, site, addDays(W, -30))),
    );
    expect(result).toEqual({ shifts: 0, added: 0, changed: 0, removed: 0 });
  });

  it('a balance file in exactly the SPEC 7 layout imports, with each row dated by its own as_of', async () => {
    const file = [
      'employee_number,time_off_code,balance_hours,as_of',
      '5006,PTO,40,2026-01-01',
      '5006,SICK,16,2/15/2026',
      '5005,PTO,8,2026-02-30',
      '5005,SICK,8,',
      `5005,PTO,8,${addDays(today, 30)}`,
    ].join('\r\n');
    const { rows, missing } = readBalanceFile(file);
    expect(missing).toEqual([]);
    const check = await checkBalanceImport(payroll, rows);
    expect(check.ok).toBe(2);
    expect(check.errors).toBe(3);
    expect(check.rows.map((row) => row.asOf)).toEqual(['2026-01-01', '2026-02-15', null, null, null]);
    expect(check.rows[2]!.error).toMatch(/as of date: .*2026-02-30.* is not a real date/);
    expect(check.rows[3]!.error).toMatch(/No as of date/);
    expect(check.rows[4]!.error).toMatch(/is after today/);
    const saved = await commitBalanceImport(payroll, { rows, fileName: 'time_off_balances.csv' });
    expect(saved).toMatchObject({ saved: 2, skipped: 3 });
    const ledger = await org.query<{ code: string; minutes: number; entry_date: string }>(
      "select t.code, l.minutes, to_char(l.entry_date, 'YYYY-MM-DD') as entry_date from crew.time_off_ledger l join crew.time_off_types t on t.id = l.type_id where l.org_id = $1 and l.import_ref = $2 order by t.code",
      [org.orgId, saved.importRef],
    );
    // Fay used 8 sick hours on MON of W, after 2026-02-15. Her balance on 2026-02-15 was 0, so setting 16 h then
    // writes 16 h, and the 8 h used later stay used: 8 h now.
    expect(check.rows[1]).toMatchObject({
      onDate: '2026-02-15',
      asOfBefore: 0,
      asOfAfter: 960,
      nowBefore: -480,
      nowAfter: 480,
      delta: 960,
    });
    expect(ledger).toEqual([
      { code: 'PTO', minutes: 2400, entry_date: '2026-01-01' },
      { code: 'SICK', minutes: 960, entry_date: '2026-02-15' },
    ]);
    const sick = await typeId('SICK');
    expect(
      (await readPersonTimeOff(payroll, ids.f!)).balances.find((balance) => balance.typeId === sick)!.minutes,
    ).toBe(480);
  });

  it('a balance imported as of a date before an approved request and the request add up (40.00 h less 8.00 h is 32.00 h)', async () => {
    const pto = await typeId('PTO');
    const sick = await typeId('SICK');
    // Di takes an approved 8 hour day of PTO on the Tuesday of the week before W (nothing scheduled: 8 hours).
    const used = addDays(W, -5);
    await requestTimeOff(supervisor, {
      personId: ids.d!,
      typeId: pto,
      startDate: used,
      endDate: used,
      approveNow: true,
    });
    const balanceOf = async (type: string) =>
      (await readPersonTimeOff(payroll, ids.d!)).balances.find((balance) => balance.typeId === type)!.minutes;
    expect(await balanceOf(pto)).toBe(-480);
    // Payroll's file says Di had 40 h of PTO two weeks before that day; the SICK rows are listed newest first.
    const asOf = addDays(W, -14);
    const { rows } = readBalanceFile(
      [
        'employee_number,time_off_code,balance_hours,as_of',
        `5004,PTO,40,${asOf}`,
        `5004,SICK,10,${addDays(asOf, 3)}`,
        `5004,SICK,4,${asOf}`,
      ].join('\n'),
    );
    const check = await checkBalanceImport(payroll, rows);
    expect(check.rows[0]).toMatchObject({
      asOfBefore: 0,
      asOfAfter: 2400,
      nowBefore: -480,
      nowAfter: 1920,
      delta: 2400,
    });
    // Rows build on each other in date order: 4 h on the earlier date, then 6 h more to reach 10 h three days later.
    expect(check.rows[2]).toMatchObject({ asOfBefore: 0, asOfAfter: 240, delta: 240 });
    expect(check.rows[1]).toMatchObject({ asOfBefore: 240, asOfAfter: 600, nowAfter: 600, delta: 360 });
    await commitBalanceImport(payroll, { rows, fileName: 'di.csv' });
    expect(await balanceOf(pto)).toBe(1920);
    expect(await balanceOf(sick)).toBe(600);
    // Checked again, the same file changes nothing.
    const again = await checkBalanceImport(payroll, rows);
    expect(again).toMatchObject({ ok: 0, unchanged: 3, errors: 0 });
  });

  it('saves a balance file whose long name is cut at an emoji (F-174)', async () => {
    const { rows } = readBalanceFile(
      `employee_number,time_off_code,balance_hours,as_of\n5004,SICK,12,${addDays(W, -7)}`,
    );
    const saved = await commitBalanceImport(payroll, { rows, fileName: `${'a'.repeat(119)}\u{1F600}.csv` });
    expect(saved).toMatchObject({ saved: 1 });
    const logged = await org.query<{ file: string }>(
      `select after->>'file' as file from crew.activity where org_id = $1 and entity_id::text = $2`,
      [org.orgId, saved.importRef],
    );
    expect(logged).toEqual([{ file: 'a'.repeat(119) }]);
  });

  it('T-08 keeps a supervisor from approving their own leave or editing their own punches despite higher roles elsewhere', async () => {
    const other = await createSite(owner, { code: 'OTHER', name: 'Other', timezone: TZ, weekStart: 0 });
    const date = addDays(FUTURE, 36);
    const asked = await requestTimeOff(worker, {
      typeId: await typeId('UNPAID'),
      startDate: date,
      endDate: date,
    });
    const { orgId, userId } = worker;
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'crew','crew.supervisor',$3),($1,$2,'crew','crew.admin',$4)",
        [orgId, userId, { site: [site] }, { site: [other.id] }],
      );
      for (const role of ['crew.admin', 'crew.payroll']) {
        if (role === 'crew.payroll')
          await org.query(
            "update core.member_roles set template=$3 where org_id=$1 and user_id=$2 and app='crew' and template='crew.admin'",
            [orgId, userId, role],
          );
        await expect(decideTimeOff(worker, { requestId: asked.id, approve: true })).rejects.toMatchObject({
          code: 'FORBIDDEN',
          message: 'Someone else decides your own time off.',
        });
        for (const siteId of [site, other.id]) {
          await expect(
            editPunch(worker, {
              personId: ids.w!,
              siteId,
              workDate: today,
              action: 'add',
              kind: 'out',
              time: '15:30',
              reasonCode: 'forgot_out',
              reason: 'Left at 3:30',
            }),
          ).rejects.toMatchObject({
            code: 'FORBIDDEN',
            message: 'Ask another supervisor or payroll to fix your own time card.',
          });
        }
      }
    } finally {
      vi.unstubAllEnvs();
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='crew'", [
        orgId,
        userId,
      ]);
    }
  });

  it('T-08 permits custom grants for colleagues but denies self-review even with an admin grant elsewhere', async () => {
    const other = await createSite(owner, { code: 'ALT', name: 'Alternate', timezone: TZ, weekStart: 0 });
    const date = addDays(FUTURE, 43);
    const request = { typeId: await typeId('UNPAID'), startDate: date, endDate: date, approveNow: true };
    const { orgId, userId } = worker;
    const [role] = await org.query<{ id: string }>(
      "insert into core.roles(org_id,app,label) values ($1,'crew','Reviewer') returning id",
      [orgId],
    );
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      await org.query(
        "insert into core.role_permissions(role_id,permission) values ($1,'crew.time_off.decide'),($1,'crew.punches.edit')",
        [role!.id],
      );
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values ($1,$2,'crew',$3,$4)",
        [orgId, userId, role!.id, { site: [site] }],
      );
      const asked = await requestTimeOff(worker, { ...request, personId: ids.w!.toUpperCase() });
      expect(asked.status).toBe('pending');
      expect((await requestTimeOff(worker, { ...request, personId: ids.a! })).status).toBe('approved');
      for (const siteId of [site, other.id]) {
        if (siteId === other.id)
          await org.query(
            "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'crew','crew.admin',$3)",
            [orgId, userId, { site: [other.id] }],
          );
        await expect(decideTimeOff(worker, { requestId: asked.id, approve: true })).rejects.toMatchObject({
          code: 'FORBIDDEN',
          message: 'Someone else decides your own time off.',
        });
        expect(await readTimeCard(worker, ids.w!.toUpperCase(), today)).toMatchObject({
          self: true,
          canFix: false,
        });
        await expect(
          editPunch(worker, {
            personId: ids.w!,
            siteId,
            workDate: today,
            action: 'add',
            kind: 'out',
            time: '15:30',
            reasonCode: 'forgot_out',
            reason: 'Left at 3:30',
          }),
        ).rejects.toMatchObject({
          code: 'FORBIDDEN',
          message: 'Ask another supervisor or payroll to fix your own time card.',
        });
      }
    } finally {
      vi.unstubAllEnvs();
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='crew'", [
        orgId,
        userId,
      ]);
      await org.query('delete from core.roles where org_id=$1 and id=$2', [orgId, role!.id]);
    }
  });

  it('AZ-21 shows the attendance fixes on the site where the person may make them, and not on another', async () => {
    const other = await createSite(owner, { code: 'NEAR', name: 'Nearby', timezone: TZ, weekStart: 0 });
    const { orgId, userId } = worker;
    const roles: string[] = [];
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      for (const [permissions, siteIds] of [
        [['crew.attendance.read'], [site, other.id]],
        [['crew.attendance.read', 'crew.attendance.edit'], [site]],
      ] as const) {
        const [role] = await org.query<{ id: string }>(
          "insert into core.roles(org_id,app,label) values ($1,'crew',$2) returning id",
          [orgId, `Attendance ${roles.length}`],
        );
        roles.push(role!.id);
        for (const permission of permissions)
          await org.query('insert into core.role_permissions(role_id,permission) values ($1,$2)', [
            role!.id,
            permission,
          ]);
        await org.query(
          "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values ($1,$2,'crew',$3,$4)",
          [orgId, userId, role!.id, { site: siteIds }],
        );
      }
      expect((await readAttendance(worker, { siteId: site })).canEdit).toBe(true);
      expect((await readAttendance(worker, { siteId: other.id })).canEdit).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='crew'", [
        orgId,
        userId,
      ]);
      await org.query('delete from core.roles where org_id=$1 and id = any($2::uuid[])', [orgId, roles]);
    }
  });
});

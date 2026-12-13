/**
 * The person Schedule tab and people search against the local database (docs/crew/SPEC.md 6.1
 * `/people/[id]` and the search page): the next 4 weeks of shifts with draft or sent status, out
 * days from approved time off with no type shown, the site scope, and finding people by name or
 * number. Runs with the database guard on. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { createPerson } from './people';
import { findPeople } from './people-search';
import { PERSON_SCHEDULE_WEEKS, readPersonSchedule } from './person-schedule';
import { publishWeek } from './publish';
import { setMemberRole } from './roles';
import { addShiftsFromTemplates, assignPerson, getScheduleWeek } from './schedule';
import { ensureSetup } from './settings';
import { createSite } from './sites';
import { createTemplate } from './templates';
import { requestTimeOff } from './time-off';
import { listTimeOffTypes, saveTimeOffType } from './time-off-balances';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

describe.skipIf(!ready)('Crew person schedule and people search', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let otherSupervisor: DomainContext;
  let site: string;
  let personId: string;
  let thisWeek: string;
  let nextWeek: string;
  let outDay: string;
  let shiftOutDay: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-person-schedule');
    owner = await org.member('owner', 'Tab Owner');
    viewer = await org.member('member', 'Tab Viewer');
    otherSupervisor = await org.member('member', 'Tab Other Supervisor');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    const otherSite = (await createSite(owner, { code: 'KS9', name: 'KS9', timezone: TZ, weekStart: 0 })).id;
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    await setMemberRole(owner, { userId: otherSupervisor.userId, role: 'supervisor', siteIds: [otherSite] });
    personId = (
      await createPerson(owner, {
        number: '7701',
        firstName: 'Paloma',
        lastName: 'Quintero',
        homeSiteId: site,
      })
    ).id;
    await createPerson(owner, { number: '7702', firstName: 'Quinn', lastName: 'Parker', homeSiteId: site });
    const template = (
      await createTemplate(owner, {
        siteId: site,
        code: 'DAY',
        name: 'Day',
        startTime: '07:00',
        endTime: '15:30',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 1,
        isDefault: true,
      })
    ).id;
    // The schedule reads today in the site's zone, so the test must too (not the UTC date).
    const today = todayInZone(TZ);
    thisWeek = weekStartOf(today, 0);
    nextWeek = addDays(thisWeek, 7);
    // Next week: two shifts, then sent. The week after: one shift, left as a draft.
    await addShiftsFromTemplates(owner, { siteId: site, weekStart: nextWeek, templateIds: [template] });
    await addShiftsFromTemplates(owner, {
      siteId: site,
      weekStart: addDays(nextWeek, 7),
      templateIds: [template],
    });
    const next = (await getScheduleWeek(owner, { siteId: site, week: nextWeek })).shifts.filter(
      (shift) => shift.templateId === template,
    );
    const after = (await getScheduleWeek(owner, { siteId: site, week: addDays(nextWeek, 7) })).shifts.filter(
      (shift) => shift.templateId === template,
    );
    await assignPerson(owner, { shiftId: next[0]!.id, personId });
    await assignPerson(owner, { shiftId: next[1]!.id, personId });
    await assignPerson(owner, { shiftId: after[0]!.id, personId });
    await publishWeek(owner, { siteId: site, weekStart: nextWeek, email: false });
    const types = await listTimeOffTypes(owner);
    const typeId =
      types.find((type) => type.code === 'PTO')?.id ??
      (await saveTimeOffType(owner, { code: 'PTO', name: 'Paid time off', paid: true, usesBalance: false }))
        .id;
    outDay = addDays(nextWeek, 4);
    await requestTimeOff(owner, {
      personId,
      typeId,
      startDate: outDay,
      endDate: outDay,
      reason: 'Family visit',
      approveNow: true,
      clearShifts: false,
    });
    // Out on a day with a shift too: that shift stays on the schedule but no longer counts.
    shiftOutDay = next[1]!.workDate;
    await requestTimeOff(owner, {
      personId,
      typeId,
      startDate: shiftOutDay,
      endDate: shiftOutDay,
      reason: 'Family visit',
      approveNow: true,
      clearShifts: false,
    });
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('shows 4 weeks from this week, sent and draft weeks, paid hours and out days', async () => {
    const data = await readPersonSchedule(viewer, personId);
    expect(data.weeks).toHaveLength(PERSON_SCHEDULE_WEEKS);
    expect(data.weeks[0]!.weekStart).toBe(thisWeek);
    const sent = data.weeks.find((week) => week.weekStart === nextWeek)!;
    expect(sent.status).toBe('published');
    expect(sent.shifts).toHaveLength(2);
    expect(sent.paidMinutes).toBe(480);
    expect(sent.outShifts).toBe(1);
    expect(sent.shifts.find((shift) => shift.workDate === shiftOutDay)?.out).toBe(true);
    expect(sent.shifts.filter((shift) => !shift.out)).toHaveLength(1);
    expect(sent.shifts[0]!.time).toMatch(/7:00/);
    expect(sent.outDays).toEqual([shiftOutDay, outDay].sort());
    const draft = data.weeks.find((week) => week.weekStart === addDays(nextWeek, 7))!;
    expect(draft.status).toBe('draft');
    expect(draft.shifts).toHaveLength(1);
    expect(data.weeks[3]!.status).toBe('none');
    expect(JSON.stringify(data)).not.toMatch(/PTO|Paid time off|Family visit/);
  });

  it('keeps a supervisor of another site out', async () => {
    await expect(readPersonSchedule(otherSupervisor, personId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(readPersonSchedule(owner, 'not-a-uuid')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('finds people by part of a name or by number, inside the site scope', async () => {
    expect((await findPeople(owner, 'palo')).map((hit) => hit.name)).toEqual(['Paloma Quintero']);
    expect((await findPeople(owner, '7702')).map((hit) => hit.number)).toEqual(['7702']);
    expect(await findPeople(otherSupervisor, 'palo')).toEqual([]);
  });
});

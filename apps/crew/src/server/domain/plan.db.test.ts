/**
 * Phase 7 against the local database (docs/crew/SPEC.md 4.9, 5.7, 6.1, 7, 12 Phase 7 and 13): the 4.9 worked example
 * on a real site (1,200 kits at the site pace of 16, 4 setup, 6 hours not on a job, 8 in the draft: 85.00 hours,
 * 11 people, 3 short, $468.00 of temps); an input with no pace is listed and left out until a pace is added;
 * temp cost shows only to pay readers (and no lead DTO carries a dollar amount); a dated pace applies from its
 * date on; once the week is published the count is the published copy, unsent changes show as "plus N in the
 * draft" and approved full day time off takes a person out; Fill the gap puts 3 open slots on that day's shift;
 * the rollover takes one morning snapshot and fills worked hours; the Plan inputs import checks, commits,
 * re imports with nothing changed and undoes; an export imported back changes nothing; roles and site scope hold.
 * Runs with the database guard on. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { parseCsv } from '@/lib/csv/parse';
import { weekdayOf, weekStartOf } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { rolloverSite } from './attendance-engine';
import { addImportRows, checkImport, commitImport, createImportBatch, undoImport } from './imports';
import { createLaborClass } from './labor-classes';
import { createPerson } from './people';
import {
  exportPlanInputsCsv,
  fillGap,
  readHomePlan,
  readPlanGaps,
  readPlanPage,
  removePlanInput,
  savePace,
  savePlanDay,
  savePlanInput,
  saveSignal,
  setIndirectPercent,
  setTempRate,
} from './plan';
import { fillPlanActuals, planDays, takePlanSnapshot } from './plan-core';
import { publishWeek } from './publish';
import { setMemberRole } from './roles';
import { assignPerson, createShift, getScheduleWeek } from './schedule';
import { ensureSetup } from './settings';
import { createSite } from './sites';
import { createTemplate } from './templates';
import { requestTimeOff } from './time-off';
import { listTimeOffTypes } from './time-off-balances';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; fields?: Record<string, string> }> {
  try {
    await promise;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message, fields: error.fields };
    throw error;
  }
  throw new Error('expected a refusal');
}

/** Every string in a value, deep. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const entry of value) strings(entry, out);
  else if (value && typeof value === 'object') for (const entry of Object.values(value)) strings(entry, out);
  return out;
}

describe.skipIf(!ready)('Crew Phase 7: labor plan', { timeout: 240_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let otherSupervisor: DomainContext;
  let lead: DomainContext;
  let site: string;
  let otherSite: string;
  let first: string;
  let storyInput: string;
  const people: string[] = [];
  const today = todayInZone(TZ);
  // A Tuesday in the week after next, so the day is in the future whatever today is.
  const weekAfter = addDays(weekStartOf(today, 0), 14);
  const story = Array.from({ length: 7 }, (_, index) => addDays(weekAfter, index)).find(
    (date) => weekdayOf(date) === 2,
  )!;
  const dayOf = async (ctx: DomainContext, date = story, siteId = site) => {
    const page = await readPlanPage(ctx, { siteId });
    const found = page.days.find((day) => day.date === date);
    if (found) return { page, day: found };
    const run = await withOrg(ctx.orgId, async () =>
      planDays(
        db,
        ctx.orgId,
        { id: siteId, code: 'X', name: 'X', timezone: TZ, weekStart: 0, defaultTemplateId: first },
        [date],
        { canSeePay: page.can.pay },
      ),
    );
    return { page, day: run.days[0]! };
  };

  beforeAll(async () => {
    org = await createTestOrg('crew-plan');
    owner = await org.member('owner', 'Plan Owner');
    supervisor = await org.member('member', 'Sam Supervisor');
    otherSupervisor = await org.member('member', 'Olga Other');
    lead = await org.member('member', 'Lia Lead');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    otherSite = (await createSite(owner, { code: 'S2', name: 'Second site', timezone: TZ, weekStart: 0 })).id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: otherSupervisor.userId, role: 'supervisor', siteIds: [otherSite] });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    first = (
      await createTemplate(owner, {
        siteId: site,
        code: 'FIRST',
        name: 'First',
        startTime: '06:00',
        endTime: '14:30',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        isDefault: true,
      })
    ).id;
    for (let index = 0; index < 10; index += 1)
      people.push(
        (
          await createPerson(owner, {
            number: `70${String(index).padStart(2, '0')}`,
            firstName: `Pat${index}`,
            lastName: 'Planner',
            homeSiteId: site,
          })
        ).id,
      );
    await createPerson(owner, {
      number: '7099',
      firstName: 'Lia',
      lastName: 'Lead',
      homeSiteId: site,
      userId: lead.userId,
    });
    const temp = await createLaborClass(owner, { code: 'TEMP', name: 'Temp packer', kind: 'temp_agency' });
    await setTempRate(owner, { classId: temp.id, wage: '19.50' });
    await savePace(supervisor, {
      siteId: site,
      activity: 'kit_build',
      unitLabel: 'kits',
      unitsPerLaborHour: '16',
      effectiveFrom: addDays(today, -30),
    });
    // 8 people on the story day, in a draft week.
    const shift = await createShift(supervisor, {
      siteId: site,
      workDate: story,
      templateId: first,
      headcount: 8,
    });
    for (const personId of people.slice(0, 8))
      await assignPerson(supervisor, { shiftId: shift.id, personId });
    storyInput = (
      await savePlanInput(supervisor, {
        siteId: site,
        workDate: story,
        label: 'Kit A100 holiday gift sets',
        activity: 'kit_build',
        units: '1200',
        setupHours: '4',
      })
    ).id;
    await savePlanDay(supervisor, { siteId: site, workDate: story, indirectHours: '6' });
  }, 300_000);

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  it('works the 4.9 example on a real site: 85.00 hours, 11 people, 8 scheduled, 3 short, $468.00', async () => {
    const { page, day } = await dayOf(owner);
    expect(day.inputs[0]).toMatchObject({ pace: '16.000', paceSource: 'site', directHours100: 7500 });
    expect(day.calc).toMatchObject({
      directHours100: 7500,
      setupHours100: 400,
      indirectHours100: 600,
      indirectFrom: 'typed',
      hoursNeeded100: 8500,
      shiftHours100: 800,
      peopleNeeded: 11,
      gap: 3,
      tempCostCents: 46800,
    });
    expect(day.scheduled).toBe(8);
    expect(day.scheduledFromDraft).toBe(true);
    expect(day.state).toBe('short');
    expect(day.tempCostCents).toBe(46800);
    expect(day.explain).toContain(
      '85.00 divided by 8.00 hours a shift is 10.625, so 11 people. 8 scheduled: 3 people short.',
    );
    expect(page.tempRate).toMatchObject({ cents: 1950, wageOnly: true });
    expect(page.shift).toMatchObject({ templateName: 'First', paidMinutes: 480 });
  });

  it('lists an input with no pace and leaves it out, then counts it once a pace is added', async () => {
    const count = await savePlanInput(supervisor, {
      siteId: site,
      workDate: story,
      label: 'Cycle count',
      activity: 'receiving',
      units: '600',
    });
    let { day } = await dayOf(owner);
    const row = day.inputs.find((input) => input.id === count.id)!;
    expect(row).toMatchObject({
      pace: null,
      paceSource: 'none',
      paceWords: 'Add a target pace',
      directHours100: null,
    });
    expect(day.calc.missingPace).toEqual([count.id]);
    expect(day.calc.hoursNeeded100).toBe(8500);
    await savePace(supervisor, {
      siteId: site,
      activity: 'receiving',
      unitLabel: 'cartons',
      unitsPerLaborHour: '60',
      effectiveFrom: today,
    });
    ({ day } = await dayOf(owner));
    expect(day.calc.missingPace).toEqual([]);
    expect(day.calc.hoursNeeded100).toBe(9500);
    expect(day.calc.peopleNeeded).toBe(12);
    await removePlanInput(supervisor, count.id);
    ({ day } = await dayOf(owner));
    expect(day.calc.hoursNeeded100).toBe(8500);
  });

  it('applies a dated pace only from its date on', async () => {
    await savePace(supervisor, {
      siteId: site,
      activity: 'kit_build',
      unitLabel: 'kits',
      unitsPerLaborHour: '20',
      effectiveFrom: addDays(story, 1),
    });
    const before = (await dayOf(owner)).day;
    expect(before.calc.hoursNeeded100).toBe(8500);
    const later = await savePlanInput(supervisor, {
      siteId: site,
      workDate: addDays(story, 1),
      label: 'Kit A100 holiday gift sets',
      activity: 'kit_build',
      units: '1200',
    });
    const next = (await dayOf(owner, addDays(story, 1))).day;
    expect(next.inputs[0]).toMatchObject({ pace: '20.000', paceSince: addDays(story, 1) });
    expect(next.calc.directHours100).toBe(6000);
    await removePlanInput(supervisor, later.id);
  });

  it('shows temp cost only to pay readers, and no lead or supervisor DTO carries a dollar amount', async () => {
    expect((await dayOf(owner)).day.tempCostCents).toBe(46800);
    for (const reader of [supervisor, lead]) {
      const { page, day } = await dayOf(reader);
      expect(day.tempCostCents).toBeNull();
      expect(page.tempRate).toBeNull();
      expect(page.payHidden).toBe(true);
      expect(page.tempClasses).toEqual([]);
      expect(page.can.pay).toBe(false);
      expect(strings(page).filter((text) => /\$\s?\d/.test(text))).toEqual([]);
    }
    expect(
      (
        await refusal(
          setTempRate(supervisor, { classId: (await readPlanPage(owner)).tempRate!.classId, wage: '25' }),
        )
      ).code,
    ).toBe('FORBIDDEN');
  });

  it('lets a lead read the plan and nothing more, and keeps supervisors to their sites', async () => {
    expect((await dayOf(lead)).day.calc.gap).toBe(3);
    expect(
      (
        await refusal(
          savePlanInput(lead, {
            siteId: site,
            workDate: story,
            label: 'Nope',
            activity: 'other',
            units: '1',
          }),
        )
      ).code,
    ).toBe('FORBIDDEN');
    expect(
      (
        await refusal(
          savePlanInput(otherSupervisor, {
            siteId: site,
            workDate: story,
            label: 'Nope',
            activity: 'other',
            units: '1',
          }),
        )
      ).code,
    ).toBe('FORBIDDEN');
    expect((await refusal(removePlanInput(otherSupervisor, storyInput))).code).toBe('FORBIDDEN');
    expect(
      (
        await refusal(
          savePace(supervisor, {
            siteId: null,
            activity: 'pick_pack',
            unitsPerLaborHour: '45',
            effectiveFrom: today,
          }),
        )
      ).code,
    ).toBe('VALIDATION');
    expect((await refusal(setIndirectPercent(supervisor, { percent: '8' }))).code).toBe('FORBIDDEN');
    expect((await readPlanPage(otherSupervisor)).sites.map((entry) => entry.id)).toEqual([otherSite]);
    const bad = await refusal(
      savePlanInput(supervisor, {
        siteId: site,
        workDate: story,
        label: '',
        activity: 'kit_build',
        units: '-3',
        unitsPerLaborHour: '0',
      }),
    );
    expect(bad.code).toBe('VALIDATION');
    expect(Object.keys(bad.fields ?? {}).sort()).toEqual(['label', 'units', 'unitsPerLaborHour']);
  });

  it('works time not on a job from the percent when the day has no typed hours', async () => {
    await setIndirectPercent(owner, { percent: '8' });
    await savePlanDay(supervisor, { siteId: site, workDate: story, indirectHours: null });
    let { day } = await dayOf(owner);
    expect(day.calc).toMatchObject({ indirectFrom: 'percent', indirectHours100: 600, hoursNeeded100: 8500 });
    await setIndirectPercent(owner, { percent: '0' });
    await savePlanDay(supervisor, { siteId: site, workDate: story, indirectHours: '6' });
    ({ day } = await dayOf(owner));
    expect(day.calc).toMatchObject({ indirectFrom: 'typed', hoursNeeded100: 8500 });
  });

  it('puts the gap beside the schedule and on Home', async () => {
    const gaps = (await readPlanGaps(supervisor, site, [story]))!;
    expect(gaps[0]).toMatchObject({ date: story, peopleNeeded: 11, scheduled: 8, gap: 3 });
    expect(await readPlanGaps(otherSupervisor, site, [story])).toBeNull();
    const home = (await readHomePlan(owner))!;
    expect(Array.isArray(home)).toBe(true);
  });

  it('Fill the gap puts 3 open slots on the day of the default shift, and the gap stays until people go on', async () => {
    const result = await fillGap(supervisor, { siteId: site, workDate: story, slots: 3 });
    expect(result).toMatchObject({ added: 3, made: false });
    const week = await getScheduleWeek(supervisor, { siteId: site, week: story });
    const shift = week.shifts.find((entry) => entry.workDate === story && entry.templateId === first)!;
    expect(shift.headcount).toBe(11);
    expect(shift.openSlots).toBe(3);
    expect((await dayOf(owner)).day.calc.gap).toBe(3);
    await assignPerson(supervisor, { shiftId: shift.id, personId: people[8]! });
    expect((await dayOf(owner)).day.calc.gap).toBe(2);
    expect((await refusal(fillGap(lead, { siteId: site, workDate: story, slots: 1 }))).code).toBe(
      'FORBIDDEN',
    );
    expect(
      (await refusal(fillGap(supervisor, { siteId: site, workDate: addDays(today, -1), slots: 1 }))).code,
    ).toBe('CONFLICT');
  });

  it('counts the published copy once the week is published, shows unsent changes and takes out full day time off', async () => {
    await publishWeek(supervisor, { siteId: site, weekStart: weekStartOf(story, 0), email: false });
    let { day } = await dayOf(owner);
    expect(day).toMatchObject({
      scheduled: 9,
      scheduledFromDraft: false,
      draftExtra: 0,
      weekStatus: 'published',
    });
    const week = await getScheduleWeek(supervisor, { siteId: site, week: story });
    const shift = week.shifts.find((entry) => entry.workDate === story && entry.templateId === first)!;
    await assignPerson(supervisor, { shiftId: shift.id, personId: people[9]! });
    ({ day } = await dayOf(owner));
    expect(day).toMatchObject({ scheduled: 9, draftExtra: 1 });
    const pto = (await listTimeOffTypes(owner)).find((type) => type.code === 'PTO')!.id;
    await requestTimeOff(supervisor, {
      personId: people[0]!,
      typeId: pto,
      startDate: story,
      endDate: story,
      approveNow: true,
      clearShifts: false,
    });
    ({ day } = await dayOf(owner));
    expect(day.scheduled).toBe(8);
  });

  it('takes the morning snapshot once and fills worked hours at rollover', async () => {
    const yesterday = addDays(today, -1);
    await savePlanInput(supervisor, {
      siteId: site,
      workDate: yesterday,
      label: 'Kit A100 holiday gift sets',
      activity: 'kit_build',
      units: '160',
    });
    await savePlanInput(supervisor, {
      siteId: site,
      workDate: today,
      label: 'Kit A100 holiday gift sets',
      activity: 'kit_build',
      units: '320',
    });
    const planSite = {
      id: site,
      code: 'MAIN',
      name: 'Main',
      timezone: TZ,
      weekStart: 0,
      defaultTemplateId: first,
    };
    await withOrg(owner.orgId, () =>
      db.transaction(async (tx) => {
        expect(await takePlanSnapshot(tx, owner.orgId, planSite, yesterday)).toBe(true);
        expect(await takePlanSnapshot(tx, owner.orgId, planSite, yesterday)).toBe(false);
        expect(await fillPlanActuals(tx, owner.orgId, site, [yesterday], new Map([[yesterday, 600]]))).toBe(
          1,
        );
      }),
    );
    await withOrg(owner.orgId, () => db.transaction((tx) => rolloverSite(tx, owner.orgId, site)));
    const snaps = await org.query<{
      work_date: string;
      hours_needed: string;
      actual_worked_hours: string | null;
    }>(
      'select work_date::text, hours_needed::text, actual_worked_hours::text from crew.plan_snapshots where org_id = $1 order by work_date',
      [org.orgId],
    );
    expect(snaps.find((row) => row.work_date === yesterday)).toMatchObject({ hours_needed: '10.00' });
    expect(snaps.find((row) => row.work_date === today)).toMatchObject({ hours_needed: '20.00' });
    const past = (await readPlanPage(owner)).past.find((row) => row.date === yesterday)!;
    expect(past).toMatchObject({ plannedHours100: 1000, fromSnapshot: true });
  });

  it('imports plan inputs: check, commit, again with nothing changed, undo', async () => {
    const date = addDays(story, 2);
    const headers = [
      'work_date',
      'site_code',
      'label',
      'activity',
      'units',
      'units_per_labor_hour',
      'setup_hours',
    ];
    const rows = [
      [date, '', 'Kit B220 boxes', 'kit build', '800', '', '1'],
      [date, 'S2', 'Inbound trailer', 'receiving', '1,200', '60', ''],
      [date, 'NOPE', 'Bad site', 'other', '5', '', ''],
      [date, '', 'Bad number', 'other', 'lots', '', ''],
    ];
    const batch = await createImportBatch(owner, {
      stream: 'plan_inputs',
      fileName: 'plan.csv',
      fileSize: 200,
      headers,
      columns: headers,
    });
    await addImportRows(
      owner,
      batch.id,
      rows.map((cells, index) => ({ rowNumber: index + 2, cells })),
    );
    expect(await checkImport(owner, batch.id, { mode: 'skip' })).toMatchObject({ create: 2, error: 2 });
    await commitImport(owner, batch.id);
    const day = (await dayOf(owner, date)).day;
    expect(day.inputs.map((input) => input.label)).toEqual(['Kit B220 boxes']);
    // 800 kits at the pace of 20 dated the day after the story day (an earlier test): 40.00 hours.
    expect(day.inputs[0]).toMatchObject({ activity: 'kit_build', directHours100: 4000 });
    const again = await createImportBatch(owner, {
      stream: 'plan_inputs',
      fileName: 'plan.csv',
      fileSize: 200,
      headers,
      columns: headers,
    });
    await addImportRows(
      owner,
      again.id,
      rows.slice(0, 2).map((cells, index) => ({ rowNumber: index + 2, cells })),
    );
    expect(await checkImport(owner, again.id)).toMatchObject({ create: 0, unchanged: 2 });
    // A supervisor of the first site cannot bring work in at the second site.
    const theirs = await createImportBatch(supervisor, {
      stream: 'plan_inputs',
      fileName: 'plan.csv',
      fileSize: 200,
      headers,
      columns: headers,
    });
    await addImportRows(supervisor, theirs.id, [{ rowNumber: 2, cells: rows[1]! }]);
    expect(await checkImport(supervisor, theirs.id)).toMatchObject({ error: 1 });
    expect(await undoImport(owner, batch.id)).toEqual({ removed: 2, restored: 0 });
    expect((await dayOf(owner, date)).day.inputs).toEqual([]);
  });

  it('round trips: the export imported back changes nothing', async () => {
    const file = await exportPlanInputsCsv(owner);
    const parsed = parseCsv(file.csv);
    expect(parsed.headers).toEqual([
      'entry_id',
      'work_date',
      'site_code',
      'label',
      'activity',
      'units',
      'units_per_labor_hour',
      'setup_hours',
    ]);
    expect(parsed.rows.length).toBeGreaterThan(0);
    const batch = await createImportBatch(owner, {
      stream: 'plan_inputs',
      fileName: file.fileName,
      fileSize: file.csv.length,
      headers: parsed.headers,
      columns: parsed.headers,
    });
    await addImportRows(
      owner,
      batch.id,
      parsed.rows.map((cells, index) => ({ rowNumber: index + 2, cells })),
    );
    expect(await checkImport(owner, batch.id)).toMatchObject({
      create: 0,
      update: 0,
      error: 0,
      unchanged: parsed.rows.length,
    });
  });

  it('keeps new work coming by month, with typed people per day', async () => {
    const start = addDays(today, 40);
    await saveSignal(supervisor, {
      title: 'Acme holiday kits',
      startDate: start,
      peoplePerDay: '6',
      siteId: site,
    });
    await saveSignal(supervisor, { title: 'Bolt displays', startDate: start, peoplePerDay: '8' });
    expect((await refusal(saveSignal(lead, { title: 'Nope', startDate: start }))).code).toBe('FORBIDDEN');
    const page = await readPlanPage(owner);
    expect(page.signals.map((signal) => signal.title)).toEqual(['Acme holiday kits', 'Bolt displays']);
    expect(page.signalMonths[0]!.sentence).toMatch(
      /^2 new programs start in \w+ and need about 14 more people per day\.$/,
    );
  });
});

/**
 * Phase 7 seed (docs/crew/SPEC.md section 10, org `kitstak`): the labor plan, through the real domain functions.
 *   - Target paces: kit builds 16 kits an hour at KS2 and 18 at MLT1, receiving 60 cartons and pick and pack
 *     45 lines an hour at every site. "Other work" has no pace on purpose.
 *   - The temp rate: the Temp packer class at $19.50 an hour (wage only), the class the plan prices temps at.
 *   - The story day (SPEC 4.9 worked example): Tuesday next week at KS2, 1,200 kits of Kit A100 at the site pace
 *     of 16, 4 setup hours, 6 hours not on a job typed for the day, and exactly 8 people in the draft, so the plan
 *     reads 85.00 hours, 11 people, 3 people short, $468.00 of temps. An inventory count with no pace sits on the
 *     same day, listed "Add a target pace" and left out of the hours. KS2 next week is still a draft (never
 *     published), so the count comes from the draft: the seed takes the Second shift off that Tuesday and keeps
 *     8 people on First, only while next week is the draft the seed made.
 *   - Work on the other weekdays through the end of next week at both sites, so some days are short and some extra.
 *   - The last 7 days at MLT1: work, the morning snapshot and the worked hours from the time cards, so plan
 *     against actual has rows.
 *   - One piece of new work coming, typed by hand (CRM signals arrive with Phase 8).
 * Idempotent: paces are found by site, kind and date; inputs carry `source = 'system'` and a seed source ref;
 * snapshots are taken once a day. Checks fail the run unless the story day reads exactly as the spec says.
 */
import 'server-only';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  laborClasses,
  planInputs,
  planPaces,
  planSignals,
  scheduleWeeks,
  shiftAssignments,
  shifts,
  sites,
  timeDays,
} from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { savePace, savePlanDay, savePlanInput, saveSignal, setTempRate } from '@/server/domain/plan';
import { fillPlanActuals, planDays, takePlanSnapshot, type PlanSite } from '@/server/domain/plan-core';
import { removeShift, unassignPerson, updateShift } from '@/server/domain/schedule';
import { addDays } from '@/lib/dates';
import type { PlanActivity } from '@/lib/plan';
import { weekdayOf, weekStartOf } from '@/lib/time/zone';

export interface Phase7Summary {
  readonly paces: number;
  readonly inputs: number;
  readonly snapshots: number;
  readonly storyDay: string;
  readonly storySite: string;
  readonly reshaped: boolean;
  readonly checks: readonly string[];
}

/** The story day's people (SPEC 10: "8 scheduled"). */
export const STORY_SCHEDULED = 8;

const ref = (site: string, date: string, key: string) => `seed:plan:${site}:${date}:${key}`;

interface WorkRow {
  readonly key: string;
  readonly label: string;
  readonly activity: PlanActivity;
  readonly units: string;
  readonly setupHours?: string;
  readonly pace?: string | null;
}

/** A small seeded spread, so the days are not all the same. */
const wiggle = (date: string, salt: number) => (Number(date.replace(/-/g, '')) * 31 + salt * 17) % 7;

function siteWork(code: string, date: string): WorkRow[] {
  const day = weekdayOf(date);
  if (day === 0 || day === 6) return [];
  const w = wiggle(date, code.length);
  if (code === 'MLT1') {
    return [
      {
        key: 'kits',
        label: 'Kit B220 subscription boxes',
        activity: 'kit_build',
        units: String(2900 + w * 110),
        setupHours: '3',
      },
      { key: 'recv', label: 'Inbound containers', activity: 'receiving', units: String(1500 + w * 120) },
      { key: 'pick', label: 'Retail orders to ship', activity: 'pick_pack', units: String(1200 + w * 90) },
    ];
  }
  return [
    {
      key: 'kits',
      label: 'Kit C310 sample packs',
      activity: 'kit_build',
      units: String(720 + w * 40),
      setupHours: '2',
    },
    { key: 'pick', label: 'Sample pack orders', activity: 'pick_pack', units: String(360 + w * 30) },
  ];
}

const toPlanSite = (site: typeof sites.$inferSelect): PlanSite => ({
  id: site.id,
  code: site.code,
  name: site.name,
  timezone: site.timezone,
  weekStart: site.weekStart,
  defaultTemplateId: site.defaultTemplateId,
});

export const seedPhase7 = scoped(async function seedPhase7(ctx: DomainContext): Promise<Phase7Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)))
    .orderBy(asc(sites.code));
  const mlt1 = siteRows.find((site) => site.code.toUpperCase() === 'MLT1');
  const ks2 = siteRows.find((site) => site.code.toUpperCase() === 'KS2');
  if (!mlt1 || !ks2) throw new Error('Seed: sites MLT1 and KS2 are needed.');
  const today = todayInZone(ks2.timezone);

  // 1. Target paces, dated 60 days back so last week's plan has them too.
  const paceFrom = addDays(today, -60);
  const PACES: readonly {
    readonly siteId: string | null;
    readonly activity: PlanActivity;
    readonly unitLabel: string;
    readonly pace: string;
    readonly note: string;
  }[] = [
    {
      siteId: ks2.id,
      activity: 'kit_build',
      unitLabel: 'kits',
      pace: '16',
      note: 'Time study on line 1, October.',
    },
    {
      siteId: mlt1.id,
      activity: 'kit_build',
      unitLabel: 'kits',
      pace: '18',
      note: 'Two person cells with a conveyor.',
    },
    {
      siteId: null,
      activity: 'receiving',
      unitLabel: 'cartons',
      pace: '60',
      note: 'Floor loaded containers.',
    },
    {
      siteId: null,
      activity: 'pick_pack',
      unitLabel: 'lines',
      pace: '45',
      note: 'Cart picking, single line orders.',
    },
  ];
  const havePaces = await db
    .select()
    .from(planPaces)
    .where(and(eq(planPaces.orgId, ctx.orgId), isNull(planPaces.deletedAt)));
  for (const pace of PACES) {
    if (havePaces.some((row) => row.siteId === pace.siteId && row.activity === pace.activity)) continue;
    await savePace(ctx, {
      siteId: pace.siteId,
      activity: pace.activity,
      unitLabel: pace.unitLabel,
      unitsPerLaborHour: pace.pace,
      effectiveFrom: paceFrom,
      note: pace.note,
    });
  }

  // 2. The temp rate: Temp packer at $19.50 an hour.
  const [temp] = await db
    .select()
    .from(laborClasses)
    .where(
      and(
        eq(laborClasses.orgId, ctx.orgId),
        eq(laborClasses.kind, 'temp_agency'),
        isNull(laborClasses.deletedAt),
      ),
    )
    .orderBy(asc(laborClasses.code))
    .limit(1);
  if (temp && temp.wageCents !== 1950) await setTempRate(ctx, { classId: temp.id, wage: '19.50' });

  // 3. The story day: Tuesday next week at KS2, with exactly 8 people in the draft.
  const nextWeek = addDays(weekStartOf(todayInZone(ks2.timezone), ks2.weekStart), 7);
  const storyDay = Array.from({ length: 7 }, (_, index) => addDays(nextWeek, index)).find(
    (date) => weekdayOf(date) === 2,
  )!;
  const [week] = await db
    .select()
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, ctx.orgId),
        eq(scheduleWeeks.siteId, ks2.id),
        eq(scheduleWeeks.weekStart, weekStartOf(storyDay, ks2.weekStart)),
      ),
    );
  let reshaped = false;
  if (week && week.publishCount === 0) {
    const dayShifts = await db
      .select()
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, ks2.id),
          eq(shifts.workDate, storyDay),
          eq(shifts.status, 'active'),
          isNull(shifts.deletedAt),
        ),
      )
      .orderBy(asc(shifts.startAt));
    const live =
      dayShifts.length > 0
        ? await db
            .select({
              id: shiftAssignments.id,
              shiftId: shiftAssignments.shiftId,
              personId: shiftAssignments.personId,
            })
            .from(shiftAssignments)
            .where(
              and(
                eq(shiftAssignments.orgId, ctx.orgId),
                inArray(
                  shiftAssignments.shiftId,
                  dayShifts.map((shift) => shift.id),
                ),
                isNull(shiftAssignments.deletedAt),
              ),
            )
            .orderBy(asc(shiftAssignments.createdAt))
        : [];
    const people = new Set(live.map((row) => row.personId));
    const first = dayShifts.find((shift) => shift.templateId === ks2.defaultTemplateId) ?? dayShifts[0];
    // A Fill the gap tried in the browser leaves open slots on First: the story goes back to 8 of 8.
    if (
      first &&
      (people.size !== STORY_SCHEDULED || first.headcount !== STORY_SCHEDULED || dayShifts.length > 1)
    ) {
      for (const shift of dayShifts.filter((row) => row.id !== first.id)) await removeShift(ctx, shift.id);
      const onFirst = live.filter((row) => row.shiftId === first.id);
      for (const extra of onFirst.slice(STORY_SCHEDULED)) await unassignPerson(ctx, extra.id);
      const [fresh] = await db
        .select({ version: shifts.version, headcount: shifts.headcount })
        .from(shifts)
        .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, first.id)));
      if (fresh && fresh.headcount !== STORY_SCHEDULED)
        await updateShift(ctx, first.id, fresh.version, { headcount: STORY_SCHEDULED });
      reshaped = true;
    }
  }

  // 4. Inputs: the story day, the next 14 days at both sites, and the last 7 days at MLT1.
  const have = new Map(
    (
      await db
        .select({
          id: planInputs.id,
          sourceRef: planInputs.sourceRef,
          units: planInputs.units,
          version: planInputs.version,
        })
        .from(planInputs)
        .where(
          and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.source, 'system'), isNull(planInputs.deletedAt)),
        )
    ).map((row) => [row.sourceRef, row]),
  );
  let inputs = 0;
  const add = async (site: typeof ks2, date: string, row: WorkRow) => {
    const sourceRef = ref(site.code, date, row.key);
    const found = have.get(sourceRef);
    if (found && Number(found.units) === Number(row.units)) return;
    await savePlanInput(
      ctx,
      {
        id: found?.id ?? null,
        version: found?.version ?? null,
        siteId: site.id,
        workDate: date,
        label: row.label,
        activity: row.activity,
        units: row.units,
        unitsPerLaborHour: row.pace ?? null,
        setupHours: row.setupHours ?? '0',
      },
      found ? {} : { source: 'system', sourceRef },
    );
    inputs += 1;
  };
  await add(ks2, storyDay, {
    key: 'story-kits',
    label: 'Kit A100 holiday gift sets',
    activity: 'kit_build',
    units: '1200',
    setupHours: '4',
  });
  await add(ks2, storyDay, {
    key: 'story-count',
    label: 'Inventory cycle count',
    activity: 'other',
    units: '3000',
  });
  await savePlanDay(ctx, {
    siteId: ks2.id,
    workDate: storyDay,
    indirectHours: '6',
    note: 'Line changeover training before the holiday run.',
  });
  // Work is known through the end of next week; the week after is not planned yet (those days say "No work planned").
  for (let offset = 0; offset < 14; offset += 1) {
    for (const site of [mlt1, ks2]) {
      const date = addDays(todayInZone(site.timezone), offset);
      if (date >= addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), 14)) continue;
      if (site.id === ks2.id && date === storyDay) continue;
      for (const row of siteWork(site.code, date)) await add(site, date, row);
    }
  }
  const mltToday = todayInZone(mlt1.timezone);
  for (let back = 7; back >= 1; back -= 1) {
    const date = addDays(mltToday, -back);
    for (const row of siteWork(mlt1.code, date)) await add(mlt1, date, row);
  }

  // 5. Plan against actual: morning snapshots of the last 7 days at MLT1 and their worked hours.
  let snapshots = 0;
  const pastDates = Array.from({ length: 7 }, (_, index) => addDays(mltToday, index - 7));
  await db.transaction(async (tx) => {
    for (const date of [...pastDates, mltToday])
      if (await takePlanSnapshot(tx, ctx.orgId, toPlanSite(mlt1), date)) snapshots += 1;
    const worked = await tx
      .select({ workDate: timeDays.workDate, minutes: sql<number>`sum(${timeDays.workedMinutes})::int` })
      .from(timeDays)
      .where(
        and(
          eq(timeDays.orgId, ctx.orgId),
          eq(timeDays.siteId, mlt1.id),
          inArray(timeDays.workDate, pastDates),
        ),
      )
      .groupBy(timeDays.workDate);
    await fillPlanActuals(
      tx,
      ctx.orgId,
      mlt1.id,
      pastDates,
      new Map(worked.map((row) => [row.workDate, row.minutes])),
    );
  });

  // 6. New work coming, typed by hand.
  const [signal] = await db
    .select({ id: planSignals.id })
    .from(planSignals)
    .where(
      and(
        eq(planSignals.orgId, ctx.orgId),
        eq(planSignals.source, 'system'),
        eq(planSignals.sourceRef, 'seed:signal:brightline'),
        isNull(planSignals.deletedAt),
      ),
    );
  if (!signal) {
    const start = addDays(today, 40);
    await saveSignal(
      ctx,
      {
        title: 'Brightline subscription boxes',
        startDate: start,
        peoplePerDay: '6',
        siteId: mlt1.id,
        note: 'Signed in November, first ship in about six weeks.',
      },
      { source: 'system', sourceRef: 'seed:signal:brightline' },
    );
    await saveSignal(
      ctx,
      {
        title: 'Northpeak retail displays',
        startDate: addDays(start, 9),
        peoplePerDay: null,
        siteId: null,
        note: 'Waiting on the forecast.',
      },
      { source: 'system', sourceRef: 'seed:signal:northpeak' },
    );
  }

  // 7. Checks: the story day reads exactly as SPEC 4.9 says.
  const checks: string[] = [];
  const [story] = (await planDays(db, ctx.orgId, toPlanSite(ks2), [storyDay], { canSeePay: true })).days;
  if (!story) checks.push('the story day has no plan');
  else {
    if (story.calc.hoursNeeded100 !== 8500)
      checks.push(`story day hours needed ${story.calc.hoursNeeded100 / 100}, expected 85.00`);
    if (story.calc.peopleNeeded !== 11)
      checks.push(`story day people needed ${story.calc.peopleNeeded}, expected 11`);
    if (story.scheduled !== STORY_SCHEDULED)
      checks.push(`story day scheduled ${story.scheduled}, expected ${STORY_SCHEDULED}`);
    if (story.calc.gap !== 3) checks.push(`story day gap ${story.calc.gap}, expected 3 people short`);
    if (story.calc.tempCostCents !== 46800)
      checks.push(`story day temp cost ${story.calc.tempCostCents}, expected 46800 cents`);
    if (story.calc.missingPace.length !== 1)
      checks.push(`story day rows without a pace ${story.calc.missingPace.length}, expected 1`);
  }
  const [paceCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(planPaces)
    .where(and(eq(planPaces.orgId, ctx.orgId), isNull(planPaces.deletedAt)));
  return {
    paces: paceCount?.n ?? 0,
    inputs,
    snapshots,
    storyDay,
    storySite: ks2.code,
    reshaped,
    checks:
      checks.length > 0
        ? checks
        : [`ok (KS2 ${storyDay}: 85.00 hours, 11 needed, 8 scheduled, 3 short, $468.00)`],
  };
});

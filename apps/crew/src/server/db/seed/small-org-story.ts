/**
 * The clock story, approvals, time off, cards and the plan for a small Crew seed org (docs/crew/SPEC.md 10).
 *   - Northwind (California, 4 by 10 hour days): last week one person works a 13 hour day (double time
 *     past 12), one adds a Saturday after 40 hours (weekly overtime), one takes no meal on a 10 hour day
 *     (meal missed) and one takes a 20 minute meal (meal short). Last week is approved with those
 *     warnings ticked and sent to payroll; this week has punches through now.
 *   - crew-only (Federal): one late clock in and one missing clock out yesterday; last week approved.
 * Punches go through `recordPunch` with fixed client refs, so a second run stores nothing new and a run on
 * a later day tops the story up to now. The plan is typed by hand: neither org reads WMS, Projects or Pulse.
 */
import 'server-only';
import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import {
  laborClasses,
  payrollExports,
  people,
  personCertifications,
  planInputs,
  planPaces,
  planSignals,
  publishedAssignments,
  publishedShifts,
  shifts,
  sites,
  timeOffLedger,
  timeOffRequests,
} from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { approveWeek } from '@/server/domain/approvals';
import { rolloverSite } from '@/server/domain/attendance-engine';
import { createPayrollExport } from '@/server/domain/payroll-export';
import { savePace, savePlanInput, saveSignal, setTempRate } from '@/server/domain/plan';
import { recordPunch } from '@/server/domain/punches';
import { publishWeek } from '@/server/domain/publish';
import { assignPerson, createShift } from '@/server/domain/schedule';
import { liveCertTypes, saveCertification, saveCertType } from '@/server/domain/skills';
import { requestTimeOff } from '@/server/domain/time-off';
import { balancesFor, ensureTimeOffTypes } from '@/server/domain/time-off-core';
import { approvalRow, siteWeekDays } from '@/server/domain/week-hours';
import { addDays } from '@/lib/dates';
import { isBlocking } from '@/lib/time/card';
import { weekdayOf, weekStartOf } from '@/lib/time/zone';
import { ensureSeedKiosk } from './phase3';
import { earnedFor } from './phase6';
import type { SmallOrgPlan } from './small-org-plans';

export interface SmallStorySummary {
  readonly punches: number;
  readonly approved: readonly string[];
  readonly waiting: readonly string[];
  readonly exports: number;
  readonly timeOff: number;
  readonly cards: number;
  readonly planRows: number;
  readonly checks: readonly string[];
}

type SiteRow = typeof sites.$inferSelect;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The crew in a fixed order (by number), never a person linked to a login (supervisors keep their own cards clean). */
export async function storyCrew(ctx: DomainContext, site: SiteRow) {
  return db
    .select({ id: people.id, number: people.number, kind: people.kind })
    .from(people)
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        eq(people.homeSiteId, site.id),
        isNull(people.deletedAt),
        isNull(people.userId),
        eq(people.isSample, false),
        eq(people.status, 'active'),
      ),
    )
    .orderBy(asc(people.number));
}

/** Publishes last week and this week (after the Saturday story shift is on). Publishing again with nothing new tells nobody. */
async function publishSmallWeeks(ctx: DomainContext, site: SiteRow): Promise<void> {
  const thisWeek = weekStartOf(todayInZone(site.timezone), site.weekStart);
  for (const weekStart of [addDays(thisWeek, -7), thisWeek])
    await publishWeek(ctx, { siteId: site.id, weekStart, email: false });
}

/**
 * The Saturday after 40 hours. California counts daily overtime apart from the week, so four 10 hour days
 * are 32 regular hours: the story person also works last Friday (8 hours, 40 regular), and the Saturday
 * after it is weekly overtime. Both shifts go on before last week is published.
 */
async function addSaturday(
  ctx: DomainContext,
  site: SiteRow,
  personId: string,
  plan: SmallOrgPlan,
): Promise<void> {
  const saturday = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -1);
  const extra = [
    { workDate: addDays(saturday, -1), note: 'Rush order for Pacific Fab: one extra day.' },
    { workDate: saturday, note: 'Rush order for Pacific Fab: the second extra day, after 40 hours.' },
  ];
  for (const day of extra) {
    const [has] = await db
      .select({ id: shifts.id })
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, site.id),
          eq(shifts.workDate, day.workDate),
          isNull(shifts.deletedAt),
        ),
      );
    if (has) continue;
    const made = await createShift(ctx, {
      siteId: site.id,
      workDate: day.workDate,
      startTime: plan.template.startTime,
      endTime: '15:30',
      unpaidBreakMinutes: 30,
      headcount: 1,
      note: day.note,
    });
    await assignPerson(ctx, {
      shiftId: made.id,
      personId,
      overrideReason: 'Asked for the extra days. Over 40 hours, so Saturday pays overtime.',
    });
  }
}

interface Step {
  readonly kind: 'in' | 'out' | 'break_start' | 'break_end';
  readonly at: number;
}

/** The punches of one person on one shift, with the story on top of a plain day. */
function daySteps(input: {
  start: number;
  end: number;
  i: number;
  day: number;
  role: string | null;
  lateMinutes: number;
}): Step[] {
  const { start, end, i, day, role } = input;
  const inAt =
    role === 'late'
      ? start + input.lateMinutes * MINUTE + 20_000
      : role === 'exact'
        ? start
        : start + ((i * 3 + day) % 4) * MINUTE;
  const outAt = role === 'long' ? start + 14 * HOUR : role === 'exact' ? end : end - ((i + day) % 4) * MINUTE;
  const meal = start + 4 * HOUR + 15 * MINUTE + (i % 5) * MINUTE;
  if (role === 'no_meal')
    return [
      { kind: 'in', at: inAt },
      { kind: 'out', at: outAt },
    ];
  const mealMinutes = role === 'short_meal' ? 20 : 30;
  const steps: Step[] = [
    { kind: 'in', at: inAt },
    { kind: 'break_start', at: meal },
    { kind: 'break_end', at: meal + mealMinutes * MINUTE },
  ];
  // The 13 hour day takes its second meal before 10 hours worked, as California asks.
  if (role === 'long')
    steps.push(
      { kind: 'break_start', at: start + 9 * HOUR + 45 * MINUTE },
      { kind: 'break_end', at: start + 10 * HOUR + 15 * MINUTE },
    );
  if (role !== 'no_out') steps.push({ kind: 'out', at: outAt });
  return steps;
}

/** Writes the story's punches up to now. `topUpFrom` limits the writing to days from that date (the demo day top up). */
export async function writePunches(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
  crewIds: readonly string[],
  topUpFrom?: string,
): Promise<number> {
  const now = new Date();
  const { deviceId } = await ensureSeedKiosk(ctx, site, now);
  const today = todayInZone(site.timezone, now);
  const thisWeek = weekStartOf(today, site.weekStart);
  const from = addDays(thisWeek, -7);
  const rows = await db
    .select({
      personId: publishedAssignments.personId,
      number: people.number,
      workDate: publishedShifts.workDate,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      areaId: publishedShifts.areaId,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .innerJoin(
      people,
      and(eq(people.orgId, publishedAssignments.orgId), eq(people.id, publishedAssignments.personId)),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedShifts.siteId, site.id),
        eq(publishedShifts.status, 'active'),
        gte(publishedShifts.workDate, from),
        lte(publishedShifts.workDate, today),
        isNull(people.deletedAt),
      ),
    )
    .orderBy(asc(people.number), asc(publishedShifts.startAt));
  const pastDays = [...new Set(rows.map((row) => row.workDate).filter((date) => date < today))].sort();
  const lastPast = pastDays.at(-1) ?? null;
  const lastWeekDays = pastDays.filter((date) => date < thisWeek && weekdayOf(date) !== 6);
  const who = (n: number) => crewIds[n % Math.max(crewIds.length, 1)];
  const story = plan.punches;
  const roleOf = (personId: string, workDate: string): string | null => {
    if (story.longDay && personId === who(3) && workDate === lastWeekDays[1]) return 'long';
    if (story.saturdayAfter40 && personId === who(4)) return 'exact';
    if (story.mealMissed && personId === who(5) && workDate === lastWeekDays[2]) return 'no_meal';
    if (story.mealShort && personId === who(6) && workDate === lastWeekDays[3]) return 'short_meal';
    if (story.lateMinutes !== null && personId === who(2) && workDate === lastPast) return 'late';
    // Yesterday's missing clock out stays in this week, so last week can still be approved.
    if (story.missingOutYesterday && personId === who(1) && workDate === lastPast && lastPast >= thisWeek)
      return 'no_out';
    return null;
  };
  let saved = 0;
  for (const row of rows) {
    if (topUpFrom && row.workDate < topUpFrom) continue;
    const i = crewIds.indexOf(row.personId);
    // Today one person is late and not here yet.
    if (row.workDate === today && row.personId === who(7)) continue;
    const day = Math.round(
      (Date.parse(`${row.workDate}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
    );
    const steps = daySteps({
      start: row.startAt.getTime(),
      end: row.endAt.getTime(),
      i: Math.max(i, 0),
      day,
      role: roleOf(row.personId, row.workDate),
      lateMinutes: story.lateMinutes ?? 0,
    });
    for (const step of steps) {
      if (step.at > now.getTime()) break;
      const result = await db.transaction((tx) =>
        recordPunch(tx, ctx.orgId, {
          personId: row.personId,
          siteId: site.id,
          kind: step.kind,
          breakKind: step.kind === 'break_start' ? 'meal' : null,
          at: new Date(step.at),
          areaId: step.kind === 'in' ? row.areaId : null,
          source: 'kiosk',
          deviceId,
          clientRef: `seed-${row.number}-${row.workDate}-${step.kind}-${step.at}`.slice(0, 80),
          deviceTime: new Date(step.at),
          queued: false,
        }),
      );
      if (result.status === 'saved') saved += 1;
    }
  }
  return saved;
}

async function approveLastWeek(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
): Promise<{ approved: string[]; waiting: string[]; exports: number }> {
  const lastWeek = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
  const label = `${site.code} ${lastWeek}`;
  if ((await approvalRow(db, ctx.orgId, site.id, lastWeek))?.status !== 'approved') {
    const days = await siteWeekDays(db, ctx.orgId, site.id, lastWeek);
    if (days.length === 0) return { approved: [], waiting: [label], exports: 0 };
    if (days.some((entry) => entry.exceptions.some(isBlocking)))
      return { approved: [], waiting: [label], exports: 0 };
    await approveWeek(ctx, {
      siteId: site.id,
      weekStart: lastWeek,
      accepted: days
        .filter((entry) => entry.exceptions.length > 0)
        .map((entry) => ({ personId: entry.personId, workDate: entry.workDate })),
    });
  }
  let exports = 0;
  if (plan.exportLastWeek) {
    const sent = await db
      .select({ weeks: payrollExports.weeks })
      .from(payrollExports)
      .where(eq(payrollExports.orgId, ctx.orgId));
    if (
      !sent.some((row) => row.weeks.some((week) => week.siteId === site.id && week.weekStart === lastWeek))
    ) {
      await createPayrollExport(ctx, {
        weeks: [{ siteId: site.id, weekStart: lastWeek }],
        layout: 'generic_week',
      });
      exports = 1;
    }
  }
  return { approved: [label], waiting: [], exports };
}

async function seedTimeOff(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
  crewIds: readonly string[],
): Promise<number> {
  const types = await ensureTimeOffTypes(db, ctx.orgId);
  const pto = types.find((type) => type.code === 'PTO');
  const sick = types.find((type) => type.code === 'SICK');
  if (!pto || !sick) throw new Error('Seed: the default time off types are missing.');
  const today = todayInZone(site.timezone);
  const employees = await db
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        eq(people.kind, 'employee'),
        isNull(people.deletedAt),
        eq(people.isSample, false),
      ),
    )
    .orderBy(asc(people.number));
  const balances = await balancesFor(
    db,
    ctx.orgId,
    employees.map((row) => row.id),
  );
  const rows: (typeof timeOffLedger.$inferInsert)[] = [];
  for (const [index, person] of employees.entries()) {
    if (!balances.get(person.id)?.has(pto.id))
      rows.push({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: pto.id,
        entryDate: addDays(today, -30),
        minutes: (24 + (index % 4) * 8) * 60,
        reason: 'set',
        note: 'Starting balance',
        createdBy: ctx.userId,
      });
    if (!balances.get(person.id)?.has(sick.id))
      rows.push({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: sick.id,
        entryDate: addDays(today, -30),
        minutes: 24 * 60,
        reason: 'set',
        note: 'Starting balance',
        createdBy: ctx.userId,
      });
  }
  if (rows.length > 0) await db.insert(timeOffLedger).values(rows);
  const [any] = await db
    .select({ id: timeOffRequests.id })
    .from(timeOffRequests)
    .where(eq(timeOffRequests.orgId, ctx.orgId))
    .limit(1);
  if (any) return 0;
  const nextWeek = addDays(weekStartOf(today, site.weekStart), 7);
  const firstDay = plan.template.weekdays[0] ?? 1;
  const lastDay = plan.template.weekdays.at(-1) ?? 5;
  let made = 0;
  for (let n = 0; n < plan.timeOff.approved; n += 1) {
    const personId = crewIds[(8 + n) % crewIds.length];
    if (!personId) continue;
    const start = addDays(nextWeek, n === 0 ? firstDay : firstDay + 7);
    await requestTimeOff(ctx, {
      personId,
      typeId: pto.id,
      startDate: start,
      endDate: addDays(start, n === 0 ? 1 : 0),
      reason: n === 0 ? 'Family wedding out of town' : 'Moving to a new apartment',
      approveNow: true,
      clearShifts: false,
    });
    made += 1;
  }
  for (let n = 0; n < plan.timeOff.pending; n += 1) {
    const personId = crewIds[(10 + n) % crewIds.length];
    if (!personId) continue;
    await requestTimeOff(ctx, {
      personId,
      typeId: sick.id,
      startDate: addDays(nextWeek, lastDay),
      endDate: addDays(nextWeek, lastDay),
      minutesPerDay: 240,
      reason: 'Dentist in the morning',
    });
    made += 1;
  }
  return made;
}

async function seedCards(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
  crewIds: readonly string[],
): Promise<number> {
  const have = await liveCertTypes(db, ctx.orgId);
  for (const type of plan.certs)
    if (!have.some((row) => row.code === type.code)) await saveCertType(ctx, { ...type, warnDays: 30 });
  const types = await liveCertTypes(db, ctx.orgId);
  const [any] = await db
    .select({ id: personCertifications.id })
    .from(personCertifications)
    .where(and(eq(personCertifications.orgId, ctx.orgId), isNull(personCertifications.deletedAt)))
    .limit(1);
  if (any) return 0;
  const today = todayInZone(site.timezone);
  let cards = 0;
  for (const [index, personId] of crewIds.entries()) {
    for (const [t, spec] of plan.certs.entries()) {
      if ((index + t) % plan.cardEvery !== 0) continue;
      const type = types.find((row) => row.code === spec.code);
      if (!type) continue;
      const ending = plan.endingInDays !== null && index === 0 && t === 0;
      const earnedOn = ending
        ? earnedFor(today, spec.validMonths, plan.endingInDays!)
        : addDays(today, -60 - index * 23);
      await saveCertification(ctx, { personId, typeId: type.id, earnedOn });
      cards += 1;
    }
  }
  return cards;
}

async function seedPlan(ctx: DomainContext, plan: SmallOrgPlan, site: SiteRow): Promise<number> {
  const today = todayInZone(site.timezone);
  const paces = await db
    .select()
    .from(planPaces)
    .where(and(eq(planPaces.orgId, ctx.orgId), isNull(planPaces.deletedAt)));
  for (const pace of plan.paces) {
    if (paces.some((row) => row.activity === pace.activity)) continue;
    await savePace(ctx, {
      siteId: site.id,
      activity: pace.activity,
      unitLabel: pace.unitLabel,
      unitsPerLaborHour: pace.pace,
      effectiveFrom: addDays(today, -60),
      note: pace.note,
    });
  }
  const temp = plan.classes.find((row) => row.tempWage);
  if (temp) {
    const [row] = await db
      .select({ id: laborClasses.id, wageCents: laborClasses.wageCents })
      .from(laborClasses)
      .where(
        and(
          eq(laborClasses.orgId, ctx.orgId),
          eq(laborClasses.code, temp.code),
          isNull(laborClasses.deletedAt),
        ),
      );
    if (row && row.wageCents !== Math.round(Number(temp.tempWage) * 100))
      await setTempRate(ctx, { classId: row.id, wage: temp.tempWage! });
  }
  let rows = 0;
  for (let offset = 0; offset < 14; offset += 1) {
    const date = addDays(today, offset);
    if (!plan.template.weekdays.includes(weekdayOf(date))) continue;
    for (const work of plan.work) {
      const sourceRef = `seed:plan:${site.code}:${date}:${work.key}`;
      const [found] = await db
        .select({ id: planInputs.id })
        .from(planInputs)
        .where(
          and(
            eq(planInputs.orgId, ctx.orgId),
            eq(planInputs.sourceRef, sourceRef),
            isNull(planInputs.deletedAt),
          ),
        );
      if (found) continue;
      const units = work.base + ((offset * 5) % 4) * work.step;
      await savePlanInput(
        ctx,
        {
          siteId: site.id,
          workDate: date,
          label: work.label,
          activity: work.activity,
          units: String(units),
          setupHours: work.setupHours ?? '0',
        },
        { source: 'system', sourceRef },
      );
      rows += 1;
    }
  }
  for (const signal of plan.signals) {
    const sourceRef = `seed:signal:${signal.key}`;
    const [found] = await db
      .select({ id: planSignals.id })
      .from(planSignals)
      .where(
        and(
          eq(planSignals.orgId, ctx.orgId),
          eq(planSignals.sourceRef, sourceRef),
          isNull(planSignals.deletedAt),
        ),
      );
    if (!found)
      await saveSignal(
        ctx,
        {
          title: signal.title,
          startDate: addDays(today, signal.inDays),
          peoplePerDay: signal.peoplePerDay,
          siteId: site.id,
          note: signal.note,
        },
        { source: 'system', sourceRef },
      );
  }
  return rows;
}

/** The checks the story must pass: overtime and meal flags where the plan put them. */
async function storyChecks(ctx: DomainContext, plan: SmallOrgPlan, site: SiteRow): Promise<string[]> {
  const lastWeek = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
  const days = await siteWeekDays(db, ctx.orgId, site.id, lastWeek);
  const out: string[] = [];
  const result = await db.execute<{ dt: number; ot: number }>(
    sql`select coalesce(sum(dt_minutes), 0)::int as dt, coalesce(sum(ot_minutes), 0)::int as ot from crew.time_days where org_id = ${ctx.orgId} and site_id = ${site.id} and week_start = ${lastWeek}`,
  );
  const totals = result.rows[0];
  if (plan.punches.longDay && !(Number(totals?.dt) > 0)) out.push('no double time last week');
  const saturday = days.find((day) => day.workDate === addDays(lastWeek, 6));
  if (plan.punches.saturdayAfter40 && !(Number(totals?.ot) > 0 && saturday && saturday.otMinutes > 0))
    out.push('no weekly overtime on last Saturday');
  if (plan.punches.lateMinutes !== null) {
    const late = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from crew.attendance_events where org_id = ${ctx.orgId} and site_id = ${site.id} and kind = 'late' and deleted_at is null`,
    );
    if (!(Number(late.rows[0]?.n) > 0)) out.push('no late clock in found');
  }
  if (plan.punches.mealMissed && !days.some((day) => day.exceptions.includes('meal_missed')))
    out.push('no missed meal last week');
  if (plan.punches.mealShort && !days.some((day) => day.exceptions.includes('meal_short')))
    out.push('no short meal last week');
  return out;
}

export async function seedSmallStory(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
): Promise<SmallStorySummary> {
  const crewIds = (await storyCrew(ctx, site)).map((row) => row.id);
  if (plan.punches.saturdayAfter40 && crewIds[4]) await addSaturday(ctx, site, crewIds[4], plan);
  await publishSmallWeeks(ctx, site);
  const punches = await writePunches(ctx, plan, site, crewIds);
  const from = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
  await db.transaction((tx) => rolloverSite(tx, ctx.orgId, site.id, { from }));
  const approval = await approveLastWeek(ctx, plan, site);
  const timeOff = await seedTimeOff(ctx, plan, site, crewIds);
  const cards = await seedCards(ctx, plan, site, crewIds);
  const planRows = await seedPlan(ctx, plan, site);
  const failed = [
    ...(await storyChecks(ctx, plan, site)),
    ...approval.waiting.map((week) => `${week} is still waiting`),
  ];
  return { punches, ...approval, timeOff, cards, planRows, checks: failed.length > 0 ? failed : ['ok'] };
}

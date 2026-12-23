/**
 * The day by day production plan (drizzle/0018 plan_revisions and plan_days).
 *
 * Every save is a revision. A save only touches days from today on: rows of days it changes get
 * `superseded_in` set to the new revision and new rows are written, so the rows a revision
 * replaced stay readable. Days before today are never rewritten, which keeps planned against
 * actual honest. A build's original plan is the rows of the first revision that planned it.
 */
import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { COUNTED_OUTPUT } from '@kitstak/db/programs';
import { db, type Executor } from '@/server/db';
import { builds, planDays, planRevisions, tasks } from '@/server/db/schema';
import { invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { IsoDate } from '@/lib/program-types';
import {
  carryForward,
  lineDayCapacity,
  mergePlanDays,
  nextLineDays,
  spreadQuantity,
  type LineConfig,
  type PlanDay,
} from '@/lib/production-schedule';
import type { DomainContext } from '../_shared';
import { logActivity } from '../activity';
import { calendarFor, lockSettings, todayInZone } from './_program';
import { requireProgram } from './access';
import { emitProgramChanged } from './events';
import { loadLines, toLineConfig } from './lines';

export type PlanSource = 'auto' | 'manual' | 'carry' | 'split' | 'move';

/** At most this many days for one build in one save. */
export const MAX_PLAN_DAYS = 366;
const SCALE = 1000;
const units = (qty: number) => Math.round(qty * SCALE);

export interface PlanRow {
  readonly buildId: string;
  readonly lineId: string | null;
  readonly day: IsoDate;
  readonly qty: number;
  readonly source: PlanSource;
  readonly revision: number;
  /** The build's variant, read with the current plan. */
  readonly variantId?: string | null;
}

export interface BuildPlanChange {
  readonly buildId: string;
  /** The plan for today on. Days before today must match what is saved, or be left out. */
  readonly days: readonly PlanDay[];
}

interface PlanBuild {
  readonly id: string;
  readonly lineId: string | null;
  readonly variantId: string | null;
  readonly plannedQty: number;
  readonly priorQty: number;
  readonly finished: boolean;
}

/** The current plan rows of a program, optionally for some builds and days. */
export async function loadCurrentPlan(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  filter: { buildIds?: readonly string[]; from?: IsoDate; to?: IsoDate } = {},
): Promise<PlanRow[]> {
  const where = [
    eq(planDays.orgId, ctx.orgId),
    eq(planDays.programId, programId),
    isNull(planDays.supersededIn),
  ];
  if (filter.buildIds) {
    if (filter.buildIds.length === 0) return [];
    where.push(inArray(planDays.buildId, [...filter.buildIds]));
  }
  if (filter.from) where.push(sql`${planDays.day} >= ${filter.from}::date`);
  if (filter.to) where.push(sql`${planDays.day} <= ${filter.to}::date`);
  const rows = await executor
    .select({
      buildId: planDays.buildId,
      lineId: planDays.lineId,
      day: planDays.day,
      qty: sql<number>`${planDays.qty}::float8`,
      source: planDays.source,
      revision: planDays.revision,
      variantId: builds.variantId,
    })
    .from(planDays)
    .leftJoin(builds, and(eq(builds.taskId, planDays.buildId), eq(builds.orgId, planDays.orgId)))
    .where(and(...where))
    .orderBy(planDays.day);
  return rows;
}

/** Each build's original plan: the rows of the first revision that planned it. */
export async function loadOriginalPlan(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  filter: { from?: IsoDate; to?: IsoDate } = {},
): Promise<PlanRow[]> {
  const result = await executor.execute(sql`with first as (
      select build_id, min(revision) as revision from pm.plan_days
      where org_id = ${ctx.orgId}::uuid and program_id = ${programId}::uuid group by build_id)
    select p.build_id::text as "buildId", p.line_id::text as "lineId", p.day::text as day,
      p.qty::float8 as qty, p.source, p.revision
    from pm.plan_days p join first f on f.build_id = p.build_id and f.revision = p.revision
    where p.org_id = ${ctx.orgId}::uuid and p.program_id = ${programId}::uuid
      ${filter.from ? sql`and p.day >= ${filter.from}::date` : sql``}
      ${filter.to ? sql`and p.day <= ${filter.to}::date` : sql``}
    order by p.day`);
  return result.rows as unknown as PlanRow[];
}

/** Counted output per build per day. */
export async function loadActualByBuild(
  executor: Executor,
  ctx: DomainContext,
  buildIds: readonly string[],
  range?: { readonly from: IsoDate; readonly to: IsoDate },
): Promise<Map<string, Map<IsoDate, number>>> {
  const map = new Map<string, Map<IsoDate, number>>();
  if (buildIds.length === 0) return map;
  const inRange = range ? sql`and o.work_date between ${range.from}::date and ${range.to}::date` : sql``;
  const ids = sql.join(
    buildIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await executor.execute(sql`select o.build_id::text as "buildId", o.work_date::text as day,
      sum(o.qty)::float8 as qty
    from pm.build_output o
    where o.org_id = ${ctx.orgId}::uuid and o.build_id in (${ids}) and o.deleted_at is null and ${COUNTED_OUTPUT} ${inRange}
    group by o.build_id, o.work_date`);
  for (const row of result.rows as unknown as { buildId: string; day: IsoDate; qty: number }[]) {
    const days = map.get(row.buildId) ?? new Map<IsoDate, number>();
    days.set(row.day, row.qty);
    map.set(row.buildId, days);
  }
  return map;
}

async function loadPlanBuilds(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  buildIds?: readonly string[],
): Promise<PlanBuild[]> {
  const where = [
    eq(builds.orgId, ctx.orgId),
    eq(builds.programId, programId),
    sql`${tasks.deletedAt} IS NULL`,
  ];
  if (buildIds) where.push(inArray(builds.taskId, [...buildIds]));
  const rows = await executor
    .select({
      id: builds.taskId,
      lineId: builds.lineId,
      variantId: builds.variantId,
      plannedQty: sql<number>`${builds.plannedQty}::float8`,
      priorQty: sql<number>`${builds.priorQty}::float8`,
      finished: sql<boolean>`${builds.finishedOn} IS NOT NULL`,
    })
    .from(builds)
    .innerJoin(tasks, eq(tasks.id, builds.taskId))
    .where(and(...where));
  return rows;
}

function cleanDays(days: readonly PlanDay[]): PlanDay[] {
  if (days.length > MAX_PLAN_DAYS) throw invalid(`Plan up to ${MAX_PLAN_DAYS} days at a time.`);
  for (const d of days) {
    if (!isIsoDate(d.day)) throw invalid('Pick valid dates.');
    if (!Number.isFinite(d.qty) || d.qty < 0 || d.qty >= 100_000_000)
      throw invalid('Use quantities of 0 or more.');
  }
  return mergePlanDays(days.map((d) => ({ day: d.day, qty: units(d.qty) / SCALE })));
}

/**
 * Writes one revision with the given changes. Returns the revision number, or null when nothing
 * changed. Runs inside the caller's transaction, which holds the program settings lock.
 */
async function writeRevision(
  tx: Executor,
  ctx: DomainContext,
  programId: string,
  today: IsoDate,
  changes: readonly BuildPlanChange[],
  source: PlanSource,
  note: string | null,
): Promise<number | null> {
  const ids = [...new Set(changes.map((c) => c.buildId))];
  if (ids.length !== changes.length) throw invalid('Each build can appear once in a save.');
  const list = await loadPlanBuilds(tx, ctx, programId, ids);
  if (list.length !== ids.length) throw notFound('One of the builds is gone.');
  const byId = new Map(list.map((b) => [b.id, b]));
  const current = await loadCurrentPlan(tx, ctx, programId, { buildIds: ids });
  const actual = await loadActualByBuild(tx, ctx, ids);
  const [{ next }] = (await tx
    .select({ next: sql<number>`coalesce(max(${planRevisions.number}), 0)::int + 1` })
    .from(planRevisions)
    .where(eq(planRevisions.programId, programId))) as [{ next: number }];
  const supersede: { buildId: string; day: IsoDate }[] = [];
  const insert: (typeof planDays.$inferInsert)[] = [];
  for (const change of changes) {
    const build = byId.get(change.buildId)!;
    if (build.finished) throw invalid('A finished build cannot be planned again.');
    const days = cleanDays(change.days);
    const mine = current.filter((r) => r.buildId === build.id);
    const past = mine.filter((r) => r.day < today);
    for (const d of days.filter((d) => d.day < today)) {
      const was = past.find((r) => r.day === d.day);
      if (!was || units(was.qty) !== units(d.qty)) throw invalid('Days before today cannot be changed.');
    }
    const future = days.filter((d) => d.day >= today);
    // What is still to build from today: the build less earlier work and output before today.
    const builtBefore = Array.from(actual.get(build.id) ?? []).reduce(
      (sum, [day, qty]) => (day < today ? sum + units(qty) : sum),
      0,
    );
    const open = units(build.plannedQty) - units(build.priorQty) - builtBefore;
    if (future.reduce((sum, d) => sum + units(d.qty), 0) > Math.max(0, open))
      throw invalid('The days add up to more than the build quantity.', {
        days: 'Lower a day or raise the build.',
      });
    const before = new Map(mine.filter((r) => r.day >= today).map((r) => [r.day, r]));
    const after = new Map(future.map((d) => [d.day, d]));
    for (const [day, row] of before) {
      const next = after.get(day);
      if (!next || units(next.qty) !== units(row.qty) || row.lineId !== build.lineId)
        supersede.push({ buildId: build.id, day });
    }
    for (const [day, d] of after) {
      const was = before.get(day);
      if (was && units(was.qty) === units(d.qty) && was.lineId === build.lineId) continue;
      insert.push({
        orgId: ctx.orgId,
        programId,
        buildId: build.id,
        lineId: build.lineId,
        day,
        qty: String(d.qty),
        source,
        revision: next,
      });
    }
  }
  if (supersede.length === 0 && insert.length === 0) return null;
  await tx.insert(planRevisions).values({
    orgId: ctx.orgId,
    programId,
    number: next,
    note: note?.trim().slice(0, 200) || null,
    createdBy: ctx.actorKind === 'user' ? ctx.userId : null,
  });
  for (const row of supersede)
    await tx
      .update(planDays)
      .set({ supersededIn: next })
      .where(
        and(
          eq(planDays.orgId, ctx.orgId),
          eq(planDays.buildId, row.buildId),
          eq(planDays.day, row.day),
          isNull(planDays.supersededIn),
        ),
      );
  if (insert.length) await tx.insert(planDays).values(insert);
  return next;
}

async function finishRevision(
  tx: Executor,
  ctx: DomainContext,
  programId: string,
  revision: number | null,
  source: PlanSource,
  buildCount: number,
) {
  if (revision === null) return;
  await logActivity(tx, ctx, {
    verb: 'program.plan_revised',
    entityType: 'project',
    entityId: programId,
    projectId: programId,
    after: { revision, source, builds: buildCount },
  });
  await emitProgramChanged(tx, ctx, programId);
}

/** Saves new day plans for some builds as one revision. */
export async function savePlan(
  ctx: DomainContext,
  key: string,
  changes: readonly BuildPlanChange[],
  options: { source?: PlanSource; note?: string | null } = {},
): Promise<{ revision: number | null }> {
  if (changes.length === 0) return { revision: null };
  if (changes.length > 200) throw invalid('Save up to 200 builds at a time.');
  const access = await requireProgram(ctx, key, 'build:plan');
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  const source = options.source ?? 'manual';
  const revision = await db.transaction(async (tx) => {
    await lockSettings(tx, [access.program.id], 'update');
    const rev = await writeRevision(tx, ctx, access.program.id, today, changes, source, options.note ?? null);
    await finishRevision(tx, ctx, access.program.id, rev, source, changes.length);
    return rev;
  });
  return { revision };
}

/**
 * What each line already has planned per day, and which variants, leaving out some builds. A day's
 * capacity loses one changeover for each variant after the first, as the capacity warnings count it.
 */
function lineTracker(rows: readonly PlanRow[], skip: ReadonlySet<string>) {
  const load = new Map<string, number>();
  const kinds = new Map<string, Set<string>>();
  const add = (lineId: string, day: IsoDate, qtyUnits: number, variantId: string | null | undefined) => {
    const k = `${lineId}|${day}`;
    load.set(k, (load.get(k) ?? 0) + qtyUnits);
    if (!variantId) return;
    const set = kinds.get(k) ?? new Set<string>();
    set.add(variantId);
    kinds.set(k, set);
  };
  for (const r of rows) if (r.lineId && !skip.has(r.buildId)) add(r.lineId, r.day, units(r.qty), r.variantId);
  return {
    add,
    load: (lineId: string, day: IsoDate) => (load.get(`${lineId}|${day}`) ?? 0) / SCALE,
    capacity: (line: LineConfig, day: IsoDate, variantId: string | null) => {
      const set = kinds.get(`${line.id}|${day}`);
      const count = (set?.size ?? 0) + (variantId && !set?.has(variantId) ? 1 : 0);
      return lineDayCapacity(line, Math.max(0, count - 1));
    },
  };
}

/**
 * Spreads what is left of each build over its line's open days from `from` (default today), filling
 * each day up to what the line has free. Builds with no line, or on a line with no rate, are skipped.
 * One revision.
 */
export async function autoPlan(
  ctx: DomainContext,
  key: string,
  buildIds: readonly string[],
  options: { from?: IsoDate; mode?: 'fill' | 'even'; days?: number } = {},
): Promise<{ revision: number | null; unplaced: number; skipped: number }> {
  if (buildIds.length === 0 || buildIds.length > 200) throw invalid('Pick 1 to 200 builds.');
  const access = await requireProgram(ctx, key, 'build:plan');
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  const from = options.from && options.from > today ? options.from : today;
  if (options.from && !isIsoDate(options.from)) throw invalid('Pick a valid start date.');
  return db.transaction(async (tx) => {
    await lockSettings(tx, [access.program.id], 'update');
    const lines = new Map(
      (await loadLines(tx, ctx, access.program.id, { activeOnly: true })).map((l) => [l.id, toLineConfig(l)]),
    );
    const list = await loadPlanBuilds(tx, ctx, access.program.id, buildIds);
    if (list.length !== new Set(buildIds).size) throw notFound('One of the builds is gone.');
    const all = await loadCurrentPlan(tx, ctx, access.program.id, { from: today });
    const actual = await loadActualByBuild(
      tx,
      ctx,
      list.map((b) => b.id),
    );
    const past = await loadCurrentPlan(tx, ctx, access.program.id, { buildIds: list.map((b) => b.id) });
    const tracker = lineTracker(all, new Set(list.map((b) => b.id)));
    const changes: BuildPlanChange[] = [];
    let unplaced = 0;
    let skipped = 0;
    for (const build of list) {
      const line = build.lineId ? lines.get(build.lineId) : undefined;
      // A line with no rate has no daily limit to fill against, so it is left for a manual plan.
      if (!line || build.finished || lineDayCapacity(line) === null) {
        skipped += 1;
        continue;
      }
      // Output before the first day planned. Output on that day counts against its planned units,
      // as savePlan counts it, so today's units are not taken off twice.
      const built = Array.from(actual.get(build.id) ?? []).reduce(
        (s, [day, q]) => (day < from ? s + units(q) : s),
        0,
      );
      const keepPast = past.filter((r) => r.buildId === build.id && r.day < today);
      const left = Math.max(0, units(build.plannedQty) - units(build.priorQty) - built);
      // Output already logged on the first day is planned there in full, even past the line's limit,
      // so that day never plans less than was built. Only the rest is spread.
      const builtFirst = Math.min(left, units(actual.get(build.id)?.get(from) ?? 0));
      const days = nextLineDays(line, calendar, from, options.days ?? MAX_PLAN_DAYS);
      const spread = spreadQuantity({
        qty: (left - builtFirst) / SCALE,
        days,
        mode: options.mode ?? 'fill',
        capacity: (day) => tracker.capacity(line, day, build.variantId),
        load: (day) => tracker.load(line.id, day) + (day === from ? builtFirst / SCALE : 0),
      });
      const planned = mergePlanDays(
        spread.days,
        builtFirst > 0 ? [{ day: from, qty: builtFirst / SCALE }] : [],
      );
      for (const d of planned) tracker.add(line.id, d.day, units(d.qty), build.variantId);
      unplaced += spread.unplaced;
      changes.push({ buildId: build.id, days: [...keepPast, ...planned] });
    }
    const rev = changes.length
      ? await writeRevision(tx, ctx, access.program.id, today, changes, 'auto', 'Spread across open days')
      : null;
    await finishRevision(tx, ctx, access.program.id, rev, 'auto', changes.length);
    return { revision: rev, unplaced, skipped };
  });
}

/**
 * Moves what was planned and not built on past days onto the next open days of each build's line.
 * Past days keep their plan. Builds with no line go on the program's next work day. Running it
 * again carries nothing new. One revision.
 */
export async function carryForwardPlan(
  ctx: DomainContext,
  key: string,
  buildIds?: readonly string[],
): Promise<{ revision: number | null; carried: number; unplaced: number }> {
  const access = await requireProgram(ctx, key, 'build:plan');
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  return db.transaction(async (tx) => {
    await lockSettings(tx, [access.program.id], 'update');
    const lines = new Map(
      (await loadLines(tx, ctx, access.program.id, { activeOnly: true })).map((l) => [l.id, toLineConfig(l)]),
    );
    const list = (await loadPlanBuilds(tx, ctx, access.program.id, buildIds)).filter((b) => !b.finished);
    const plan = await loadCurrentPlan(tx, ctx, access.program.id, { buildIds: list.map((b) => b.id) });
    const actual = await loadActualByBuild(
      tx,
      ctx,
      list.map((b) => b.id),
    );
    // Every build's plan from today on counts toward a line's load, these builds included.
    const future = await loadCurrentPlan(tx, ctx, access.program.id, { from: today });
    const tracker = lineTracker(future, new Set());
    const firstFuture = new Map<string, number>();
    for (const r of await loadOriginalPlan(tx, ctx, access.program.id, { from: today }))
      firstFuture.set(r.buildId, (firstFuture.get(r.buildId) ?? 0) + units(r.qty));
    const programLine: LineConfig = {
      id: 'program',
      name: 'Program',
      workingDays: null,
      daysOff: [],
      downRanges: [],
      ratePerHour: null,
      hoursPerDay: 8,
      downtimeMinutes: 0,
      changeoverMinutes: 0,
      variantIds: [],
    };
    const changes: BuildPlanChange[] = [];
    let carried = 0;
    let unplaced = 0;
    for (const build of list) {
      const mine = plan.filter((r) => r.buildId === build.id);
      if (!mine.some((r) => r.day < today)) continue;
      const line = (build.lineId && lines.get(build.lineId)) || programLine;
      const done = actual.get(build.id) ?? new Map<IsoDate, number>();
      const doneBefore = Array.from(done).reduce((sum, [day, q]) => (day < today ? sum + units(q) : sum), 0);
      const own = new Map(mine.filter((r) => r.day >= today).map((r) => [r.day, units(r.qty)]));
      const result = carryForward({
        plan: mine,
        actual: done,
        today,
        futureDays: nextLineDays(line, calendar, today, 60),
        capacity: (day) => (line === programLine ? null : tracker.capacity(line, day, build.variantId)),
        // carryForward adds this build's own future days itself, so they come out of the line load here.
        load: (day) => (line === programLine ? 0 : tracker.load(line.id, day) - (own.get(day) ?? 0) / SCALE),
        open: Math.max(0, units(build.plannedQty) - units(build.priorQty) - doneBefore) / SCALE,
        baseline: (firstFuture.get(build.id) ?? 0) / SCALE,
      });
      if (result.carried === 0) continue;
      if (line !== programLine)
        for (const d of result.plan)
          if (d.day >= today) {
            const extra = units(d.qty) - (own.get(d.day) ?? 0);
            if (extra > 0) tracker.add(line.id, d.day, extra, build.variantId);
          }
      carried += result.carried;
      unplaced += result.unplaced;
      changes.push({ buildId: build.id, days: result.plan });
    }
    const rev = changes.length
      ? await writeRevision(tx, ctx, access.program.id, today, changes, 'carry', 'Carried forward')
      : null;
    await finishRevision(tx, ctx, access.program.id, rev, 'carry', changes.length);
    return { revision: rev, carried, unplaced };
  });
}

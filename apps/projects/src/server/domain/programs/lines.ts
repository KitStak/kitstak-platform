/**
 * Production lines of a program (drizzle/0018). Each line has its own work days, days off, down
 * days, rate, downtime, changeover time and the variants it can build. Builds are assigned to a
 * line; the schedule engine (src/lib/production-schedule.ts) reads lines through `toLineConfig`.
 */
import 'server-only';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { builds, planDays, productionLines, programVariants, tasks } from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { IsoDate } from '@/lib/program-types';
import { canBuild, lineDayCapacity, type LineConfig } from '@/lib/production-schedule';
import type { DomainContext } from '../_shared';
import { logActivity } from '../activity';
import { calendarFor, lockSettings, pgError, todayInZone, versionConflict } from './_program';
import { requireProgram } from './access';
import { emitProgramChanged } from './events';

/** At most this many lines per program. */
export const MAX_LINES = 50;

export interface LineDownRangeDTO {
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly reason: string | null;
}

export interface LineDTO {
  readonly id: string;
  readonly name: string;
  readonly workingDays: readonly number[] | null;
  readonly daysOff: readonly IsoDate[];
  readonly downRanges: readonly LineDownRangeDTO[];
  readonly ratePerHour: number | null;
  readonly hoursPerDay: number;
  readonly downtimeMinutes: number;
  readonly changeoverMinutes: number;
  readonly variantIds: readonly string[];
  readonly status: 'active' | 'retired';
  readonly version: number;
  /** Units a day after downtime, with no changeover. Null when the rate is not set. */
  readonly dailyCapacity: number | null;
  /** Open builds assigned to the line. */
  readonly openBuilds: number;
}

export interface LineInput {
  readonly name: string;
  readonly workingDays: readonly number[] | null;
  readonly daysOff: readonly IsoDate[];
  readonly downRanges: readonly LineDownRangeDTO[];
  readonly ratePerHour: number | null;
  readonly hoursPerDay: number;
  readonly downtimeMinutes: number;
  readonly changeoverMinutes: number;
  readonly variantIds: readonly string[];
}

type LineRow = typeof productionLines.$inferSelect;

export function toLineConfig(row: LineRow): LineConfig {
  return {
    id: row.id,
    name: row.name,
    workingDays: row.workingDays ?? null,
    daysOff: row.daysOff,
    downRanges: row.downRanges,
    ratePerHour: row.ratePerHour === null ? null : Number(row.ratePerHour),
    hoursPerDay: Number(row.hoursPerDay),
    downtimeMinutes: row.downtimeMinutes,
    changeoverMinutes: row.changeoverMinutes,
    variantIds: row.variantIds,
  };
}

function toDTO(row: LineRow, openBuilds: number): LineDTO {
  const config = toLineConfig(row);
  return {
    ...config,
    downRanges: row.downRanges.map((r) => ({ from: r.from, to: r.to, reason: r.reason ?? null })),
    status: row.status,
    version: row.version,
    dailyCapacity: lineDayCapacity(config),
    openBuilds,
  };
}

/** The program's lines, active first, in their order. */
export async function loadLines(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  options: { activeOnly?: boolean } = {},
): Promise<LineRow[]> {
  const where = [eq(productionLines.orgId, ctx.orgId), eq(productionLines.programId, programId)];
  if (options.activeOnly) where.push(eq(productionLines.status, 'active'));
  return executor
    .select()
    .from(productionLines)
    .where(and(...where))
    .orderBy(asc(productionLines.status), asc(productionLines.position), asc(productionLines.createdAt));
}

async function openBuildCounts(executor: Executor, ctx: DomainContext, lineIds: readonly string[]) {
  if (lineIds.length === 0) return new Map<string, number>();
  const rows = await executor
    .select({ lineId: builds.lineId, count: sql<number>`count(*)::int` })
    .from(builds)
    .innerJoin(tasks, eq(tasks.id, builds.taskId))
    .where(
      and(
        eq(builds.orgId, ctx.orgId),
        inArray(builds.lineId, [...lineIds]),
        sql`${builds.finishedOn} IS NULL`,
        sql`${tasks.deletedAt} IS NULL`,
      ),
    )
    .groupBy(builds.lineId);
  return new Map(rows.map((r) => [r.lineId as string, r.count]));
}

export async function listLines(ctx: DomainContext, key: string): Promise<LineDTO[]> {
  const access = await requireProgram(ctx, key);
  const rows = await loadLines(db, ctx, access.program.id);
  const counts = await openBuildCounts(
    db,
    ctx,
    rows.map((r) => r.id),
  );
  return rows.map((row) => toDTO(row, counts.get(row.id) ?? 0));
}

function cleanInput(input: LineInput): LineInput {
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 80)
    throw invalid('Give the line a name.', { name: 'Use 1 to 80 characters.' });
  const workingDays =
    input.workingDays === null ? null : [...new Set(input.workingDays)].sort((a, b) => a - b);
  if (
    workingDays &&
    (workingDays.length === 0 || workingDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
  )
    throw invalid('Pick at least one work day.', { workingDays: 'Pick at least one day.' });
  const daysOff = [...new Set(input.daysOff)].sort();
  if (daysOff.length > 366 || daysOff.some((d) => !isIsoDate(d)))
    throw invalid('Check the days off.', { daysOff: 'Pick valid dates.' });
  const downRanges = input.downRanges.map((r) => ({
    from: r.from,
    to: r.to,
    reason: r.reason?.trim().slice(0, 120) || null,
  }));
  if (
    downRanges.length > 100 ||
    downRanges.some((r) => !isIsoDate(r.from) || !isIsoDate(r.to) || r.from > r.to)
  )
    throw invalid('Check the down days.', { downRanges: 'Each stretch needs a start on or before its end.' });
  const rate = input.ratePerHour;
  if (rate !== null && (!Number.isFinite(rate) || rate <= 0 || rate >= 10_000_000))
    throw invalid('Check the rate.', { ratePerHour: 'Use a number above 0.' });
  if (!Number.isFinite(input.hoursPerDay) || input.hoursPerDay <= 0 || input.hoursPerDay > 24)
    throw invalid('Check the hours.', { hoursPerDay: 'Use 1 to 24 hours.' });
  for (const [field, value] of [
    ['downtimeMinutes', input.downtimeMinutes],
    ['changeoverMinutes', input.changeoverMinutes],
  ] as const)
    if (!Number.isInteger(value) || value < 0 || value > 1440)
      throw invalid('Check the minutes.', { [field]: 'Use 0 to 1,440 minutes.' });
  if (input.downtimeMinutes >= input.hoursPerDay * 60)
    throw invalid('Downtime must be shorter than the work day.', { downtimeMinutes: 'Use fewer minutes.' });
  return {
    name,
    workingDays,
    daysOff,
    downRanges,
    ratePerHour: rate,
    hoursPerDay: Math.round(input.hoursPerDay * 100) / 100,
    downtimeMinutes: input.downtimeMinutes,
    changeoverMinutes: input.changeoverMinutes,
    variantIds: [...new Set(input.variantIds)],
  };
}

async function assertVariants(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  ids: readonly string[],
) {
  if (ids.length === 0) return;
  if (ids.length > 500) throw invalid('Pick fewer variants.', { variantIds: 'Pick up to 500.' });
  const rows = await executor
    .select({ id: programVariants.id })
    .from(programVariants)
    .where(
      and(
        eq(programVariants.orgId, ctx.orgId),
        eq(programVariants.programId, programId),
        inArray(programVariants.id, [...ids]),
      ),
    );
  if (rows.length !== ids.length)
    throw invalid('One of the variants is not in this program.', { variantIds: 'Pick again.' });
}

function nameTaken(error: unknown): boolean {
  const pg = pgError(error);
  return pg?.code === '23505' && pg.constraint === 'production_lines_program_name_key';
}

/** Creates a line, or updates one when `id` is given (with the version the person saw). */
export async function saveLine(
  ctx: DomainContext,
  key: string,
  raw: LineInput,
  target?: { id: string; version: number },
): Promise<LineDTO> {
  const access = await requireProgram(ctx, key, 'project:update');
  const input = cleanInput(raw);
  try {
    const row = await db.transaction(async (tx) => {
      await lockSettings(tx, [access.program.id], 'update');
      await assertVariants(tx, ctx, access.program.id, input.variantIds);
      const values = {
        name: input.name,
        workingDays: input.workingDays ? [...input.workingDays] : null,
        daysOff: [...input.daysOff],
        downRanges: [...input.downRanges],
        ratePerHour: input.ratePerHour === null ? null : String(input.ratePerHour),
        hoursPerDay: String(input.hoursPerDay),
        downtimeMinutes: input.downtimeMinutes,
        changeoverMinutes: input.changeoverMinutes,
        variantIds: [...input.variantIds],
      };
      let saved: LineRow;
      if (target) {
        const [before] = await tx
          .select()
          .from(productionLines)
          .where(
            and(
              eq(productionLines.id, target.id),
              eq(productionLines.orgId, ctx.orgId),
              eq(productionLines.programId, access.program.id),
            ),
          )
          .for('update');
        if (!before) throw notFound('That line is gone.');
        if (before.version !== target.version) throw versionConflict();
        if (before.status !== 'active') throw conflict('This line is retired.');
        if (input.variantIds.length > 0) {
          const [{ count }] = (await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(builds)
            .innerJoin(tasks, eq(tasks.id, builds.taskId))
            .where(
              and(
                eq(builds.orgId, ctx.orgId),
                eq(builds.lineId, before.id),
                sql`${builds.finishedOn} IS NULL`,
                sql`${tasks.deletedAt} IS NULL`,
                sql`(${builds.variantId} IS NOT NULL AND NOT (${builds.variantId} = ANY(${sql`ARRAY[${sql.join(
                  input.variantIds.map((v) => sql`${v}::uuid`),
                  sql`, `,
                )}]`})))`,
              ),
            )) as [{ count: number }];
          if (count > 0)
            throw invalid(
              `${count} open ${count === 1 ? 'build is' : 'builds are'} on this line for variants it would no longer build. Move ${count === 1 ? 'it' : 'them'} to another line first.`,
              { variantIds: 'Keep the variants its open builds need.' },
            );
        }
        [saved] = (await tx
          .update(productionLines)
          .set({ ...values, version: sql`${productionLines.version} + 1`, updatedAt: new Date() })
          .where(eq(productionLines.id, before.id))
          .returning()) as [LineRow];
      } else {
        const [{ count }] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(productionLines)
          .where(
            and(eq(productionLines.programId, access.program.id), eq(productionLines.status, 'active')),
          )) as [{ count: number }];
        if (count >= MAX_LINES) throw invalid(`A program can have up to ${MAX_LINES} lines.`);
        [saved] = (await tx
          .insert(productionLines)
          .values({ ...values, orgId: ctx.orgId, programId: access.program.id, position: count })
          .returning()) as [LineRow];
      }
      await logActivity(tx, ctx, {
        verb: target ? 'program.line_updated' : 'program.line_added',
        entityType: 'project',
        entityId: access.program.id,
        projectId: access.program.id,
        after: { line: saved.name },
      });
      await emitProgramChanged(tx, ctx, access.program.id);
      return saved;
    });
    const counts = await openBuildCounts(db, ctx, [row.id]);
    return toDTO(row, counts.get(row.id) ?? 0);
  } catch (error) {
    if (nameTaken(error)) throw invalid('Another line has that name.', { name: 'Pick another name.' });
    throw error;
  }
}

/**
 * Retires a line. Open builds on it lose the line, so they show up as not assigned; finished
 * builds keep it, so past output still reads by line.
 */
/**
 * Points the current plan of the given builds, from today on, at their new line, so line load reads
 * right at once. Quantities and revisions stay, so past plans and history are untouched.
 */
export async function moveFuturePlan(
  executor: Executor,
  ctx: DomainContext,
  buildIds: readonly string[],
  lineId: string | null,
  today: IsoDate,
): Promise<void> {
  if (buildIds.length === 0) return;
  await executor
    .update(planDays)
    .set({ lineId })
    .where(
      and(
        eq(planDays.orgId, ctx.orgId),
        inArray(planDays.buildId, [...buildIds]),
        sql`${planDays.supersededIn} IS NULL`,
        sql`${planDays.day} >= ${today}::date`,
      ),
    );
}

export async function retireLine(
  ctx: DomainContext,
  key: string,
  id: string,
  version: number,
): Promise<{ unassigned: number }> {
  const access = await requireProgram(ctx, key, 'project:update');
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  return db.transaction(async (tx) => {
    await lockSettings(tx, [access.program.id], 'update');
    const [line] = await tx
      .select()
      .from(productionLines)
      .where(
        and(
          eq(productionLines.id, id),
          eq(productionLines.orgId, ctx.orgId),
          eq(productionLines.programId, access.program.id),
        ),
      )
      .for('update');
    if (!line) throw notFound('That line is gone.');
    if (line.version !== version) throw versionConflict();
    if (line.status === 'retired') return { unassigned: 0 };
    await tx
      .update(productionLines)
      .set({ status: 'retired', version: sql`${productionLines.version} + 1`, updatedAt: new Date() })
      .where(eq(productionLines.id, line.id));
    const cleared = await tx
      .update(builds)
      .set({ lineId: null, version: sql`${builds.version} + 1`, updatedAt: new Date() })
      .where(and(eq(builds.orgId, ctx.orgId), eq(builds.lineId, line.id), sql`${builds.finishedOn} IS NULL`))
      .returning({ id: builds.taskId });
    await moveFuturePlan(
      tx,
      ctx,
      cleared.map((b) => b.id),
      null,
      today,
    );
    await logActivity(tx, ctx, {
      verb: 'program.line_retired',
      entityType: 'project',
      entityId: access.program.id,
      projectId: access.program.id,
      after: { line: line.name, unassigned: cleared.length },
    });
    await emitProgramChanged(tx, ctx, access.program.id);
    return { unassigned: cleared.length };
  });
}

/**
 * Checks that a line can take the given builds: it belongs to the program, it is active, and it
 * can build each build's variant. Returns the line, or null when clearing the assignment.
 */
export async function lineForBuilds(
  executor: Executor,
  ctx: DomainContext,
  programId: string,
  lineId: string | null,
  list: readonly { variantId: string | null; variantName?: string | null }[],
): Promise<LineRow | null> {
  if (lineId === null) return null;
  const [line] = await executor
    .select()
    .from(productionLines)
    .where(
      and(
        eq(productionLines.id, lineId),
        eq(productionLines.orgId, ctx.orgId),
        eq(productionLines.programId, programId),
      ),
    );
  if (!line || line.status !== 'active') throw invalid('Pick an active line.', { lineId: 'Pick a line.' });
  const misfit = list.find((b) => !canBuild(line, b.variantId));
  if (misfit)
    throw invalid(`${line.name} cannot build ${misfit.variantName ?? 'this variant'}.`, {
      lineId: 'Pick a line that builds this variant.',
    });
  return line;
}

/**
 * Replenish now (F-24): run replenishment on demand for chosen pick face locations, the way a
 * Replenishment wave rule runs it for the whole warehouse (`createReplenishmentJob`), with the
 * same permission (`automation.wave_rules.run`).
 *
 * Rules:
 *   - every location must be in the person's warehouses (scope); one outside it is not found,
 *     and a person with no warehouse links reaches none (F-114);
 *   - every location must be in one warehouse, so the run makes one job;
 *   - a pick face (location and product) with an open replenishment task is skipped, so pressing
 *     the button twice never doubles the work. The app write lock serialises writers, so two
 *     runs at once cannot both pass that check;
 *   - each location gets a plain answer: tasks created, or why not.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import * as schema from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import { notFoundError, validationError } from '@/server/api/errors';
import {
  createReplenishmentJob,
  openReplenishmentFaces,
  OPEN_TASK_REASON,
} from '@/server/domain/task-handlers/replenishment';
import { checkScope, type DomainCtx } from '@/server/domain/types';
import {
  NOT_A_PICK_FACE,
  NOTHING_NEEDED,
  type ReplenishLocationOutcome,
  type ReplenishNowResult,
} from '@/lib/replenish-now';

export const MAX_REPLENISH_LOCATIONS = 500;

export const replenishNowSchema = z.object({
  locationIds: z
    .array(z.string().trim().min(1).max(64))
    .min(1, 'Select at least one location')
    .max(MAX_REPLENISH_LOCATIONS, `Replenish at most ${MAX_REPLENISH_LOCATIONS} locations at once`),
  /** A Replenishment job type of the warehouse. Default: its first active one, by code. */
  jobTypeId: z.string().trim().min(1).max(64).optional().nullable(),
});
export type ReplenishNowInput = z.infer<typeof replenishNowSchema>;

export type { ReplenishLocationOutcome, ReplenishNowResult };

async function jobTypeFor(db: AppDb, warehouseId: string, jobTypeId: string | null | undefined) {
  const rows = await db
    .select({ id: schema.jobTypes.id, code: schema.jobTypes.code, warehouseId: schema.jobTypes.warehouseId })
    .from(schema.jobTypes)
    .where(
      and(
        eq(schema.jobTypes.operationType, 'Replenishment'),
        eq(schema.jobTypes.isActive, true),
        eq(schema.jobTypes.warehouseId, warehouseId),
        ...(jobTypeId ? [eq(schema.jobTypes.id, jobTypeId)] : []),
      ),
    )
    .orderBy(asc(schema.jobTypes.code))
    .limit(1);
  const row = rows[0];
  if (!row)
    throw validationError(
      jobTypeId
        ? 'Choose an active replenishment job type of this warehouse.'
        : 'This warehouse has no active replenishment job type. Add one under Job types first.',
    );
  return row;
}

export async function replenishNow(
  db: AppDb,
  ctx: DomainCtx,
  input: ReplenishNowInput,
): Promise<ReplenishNowResult> {
  const ids = [...new Set(input.locationIds)];
  const locs = await db.select().from(schema.locations).where(inArray(schema.locations.id, ids));
  const byId = new Map(locs.map((l) => [l.id, l]));
  // Missing and out of scope read the same: not found (existence never leaks).
  for (const id of ids) {
    const loc = byId.get(id);
    if (!loc) throw notFoundError('Location');
    checkScope(ctx, loc, 'Location');
  }
  const warehouseIds = new Set(locs.map((l) => l.warehouseId));
  if (warehouseIds.size > 1)
    throw validationError(
      'The selected locations are in different warehouses. Replenish one warehouse at a time.',
    );
  const warehouseId = locs[0]!.warehouseId;
  const jobType = await jobTypeFor(db, warehouseId, input.jobTypeId);

  // Read before the run: the faces that already have work, and which locations are pick faces.
  const openBefore = await openReplenishmentFaces(db, ids);
  const capacityRows = await db
    .select({ locationId: schema.locationProductCapacity.locationId })
    .from(schema.locationProductCapacity)
    .where(inArray(schema.locationProductCapacity.locationId, ids));
  const withCapacity = new Set(capacityRows.map((r) => r.locationId));

  const res = await createReplenishmentJob(db, ctx, {
    warehouseId,
    jobTypeId: jobType.id,
    onlyLocationIds: ids,
  });

  const tasks = res.jobId
    ? await db
        .select({ locationId: schema.tasks.targetLocationId })
        .from(schema.tasks)
        .where(eq(schema.tasks.jobId, res.jobId))
    : [];
  const jobCode = res.jobId
    ? ((
        await db
          .select({ code: schema.jobs.code })
          .from(schema.jobs)
          .where(eq(schema.jobs.id, res.jobId))
          .limit(1)
      )[0]?.code ?? null)
    : null;

  const openIds = new Set([...openBefore].map((k) => k.split(':')[0]));
  const locations = ids.map((id): ReplenishLocationOutcome => {
    const loc = byId.get(id)!;
    const taskCount = tasks.filter((t) => t.locationId === id).length;
    const reasons = [
      ...new Set(res.skipped.filter((s) => s.locationId === id).map((s) => `${s.sku}: ${s.reason}`)),
    ];
    if (taskCount === 0 && reasons.length === 0) {
      if (openIds.has(id)) reasons.push(OPEN_TASK_REASON);
      else if (!withCapacity.has(id) && loc.replenishmentType !== 'Target' && loc.areaType !== 'Picking')
        reasons.push(NOT_A_PICK_FACE);
      else reasons.push(NOTHING_NEEDED);
    }
    return { locationId: id, code: loc.code, taskCount, reasons };
  });
  return { jobId: res.jobId, jobCode, jobTypeCode: jobType.code, taskCount: res.taskCount, locations };
}

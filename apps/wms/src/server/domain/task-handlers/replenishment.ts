/**
 * Replenishment (BUILD_PLAN M03 §9, owner M03).
 *
 *   createReplenishmentJob — one job of Replenishment tasks. Pick faces with a location min / max
 *     (product capacity) are filled when below their min; a product without one falls back to
 *     `putaway.dynamicReplenishmentTargets` and its pick face (source = reserve stock, FEFO/FIFO/LIFO).
 *   executeReplenishment — Pick phase: source → cart / LP, then a Put-phase task is created
 *     for the remainder of the trip. Put / Direct Put: → target pick face. Supports LP swap
 *     (put the whole source LP) and pack-type conversion. Every move writes ledger `Replenishment`.
 */
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { jobTypeSettingsSchema, parseSettings } from '@/lib/domain-types';
import type { Priority } from '@/lib/enums';
import * as schema from '@/server/db/schema';
import { recordCreate } from '../change-log';
import { DomainError } from '../errors';
import { freeQty, type InventoryRow } from '../ledger/bucket';
import { move, moveLp } from '../ledger/operations';
import { getLocation } from '../ledger/rules';
import { rollupJob } from '../progress';
import { dynamicReplenishmentTargets } from '../putaway';
import { next } from '../sequences';
import type { DomainCtx, Tx } from '../types';
import { assertExecutable, assertQty, completeTask } from './shared';
import type { TaskExecution, TaskHandler, TaskRow } from './types';
import { dbAll, dbGet, forEachSeq } from '@/server/db/sql';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

async function nextTaskNo(tx: Tx): Promise<number> {
  return ((await dbGet<{ n: number | null }>(tx, sql`SELECT MAX(task_no) AS n FROM tasks`))?.n ?? 0) + 1;
}

/**
 * Stock that can feed a pick face: free Stock outside pick faces (a location with a min / max
 * for the product is a pick face too), in algorithm order. FEFO falls back to the received date
 * when expiry dates tie or are missing, so the oldest stock goes to the pick face first (F-81).
 */
export async function replenishmentSources(
  tx: Tx,
  warehouseId: string,
  productId: string,
  method: 'FEFO' | 'FIFO' | 'LIFO',
): Promise<InventoryRow[]> {
  const rows = (
    await tx
      .select({ inv: schema.inventory, loc: schema.locations })
      .from(schema.inventory)
      .innerJoin(schema.locations, eq(schema.locations.id, schema.inventory.locationId))
      .where(
        and(
          eq(schema.inventory.warehouseId, warehouseId),
          eq(schema.inventory.productId, productId),
          eq(schema.inventory.status, 'Stock'),
          gt(schema.inventory.onHand, 0),
          sql`${schema.inventory.damageReason} IS NULL`,
          sql`COALESCE(${schema.locations.replenishmentType}, '') <> 'Target'`,
          sql`COALESCE(${schema.locations.areaType}, '') NOT IN ('Picking','Packing','Shipment','Receiving','Returns')`,
          eq(schema.locations.preventAllocation, false),
          sql`NOT EXISTS (SELECT 1 FROM location_product_capacity c
            WHERE c.location_id = ${schema.locations.id} AND c.product_id = ${productId} AND c.max_qty > 0)`,
        ),
      )
  )
    .map((r) => r.inv)
    .filter((b) => freeQty(b) > 0);
  const received = (b: InventoryRow): string => b.receivedAt ?? '9999';
  const expiry = (b: InventoryRow): string => b.expiryDate ?? '9999';
  return rows.sort((a, b) => {
    if (method === 'LIFO') return received(b).localeCompare(received(a));
    if (method === 'FEFO')
      return expiry(a).localeCompare(expiry(b)) || received(a).localeCompare(received(b));
    return received(a).localeCompare(received(b));
  });
}

/** A pick face to fill, in units. */
export interface PickFaceNeed {
  readonly productId: string;
  readonly sku: string;
  /** Null when the product has no pick face at all. */
  readonly locationId: string | null;
  readonly toReplenish: number;
}

/**
 * Pick faces with a location min / max (location product capacity) that are below their min,
 * each topped up to its max (F-80). Free stock on the face and open replenishment tasks into it
 * both count. An empty face is always below its min, so a 0 to N setting refills when empty.
 * Open tasks hold units, whatever their pack type, except a pack-converted pick (Case of 12 to
 * Each), which counts in its higher pack; the put task it leaves behind holds units again.
 * `productIds` lists every product with such a setting in the warehouse, whether or not it needs
 * stock now: those products are only ever replenished into these faces.
 */
export async function capacityReplenishmentNeeds(
  tx: Tx,
  warehouseId: string,
): Promise<{ readonly needs: readonly PickFaceNeed[]; readonly productIds: ReadonlySet<string> }> {
  const rows = await dbAll<{
    locationId: string;
    productId: string;
    sku: string;
    minQty: number;
    maxQty: number;
    per: number | string;
    onFace: number | string;
    openQty: number | string;
  }>(
    tx,
    sql`SELECT c.location_id AS "locationId", c.product_id AS "productId", p.sku AS sku,
      c.min_qty AS "minQty", c.max_qty AS "maxQty", COALESCE(NULLIF(ppt.uom_qty, 0), 1) AS per,
      COALESCE((SELECT SUM(i.on_hand - i.allocated) FROM inventory i
        WHERE i.location_id = c.location_id AND i.product_id = c.product_id
          AND i.status = 'Stock' AND i.damage_reason IS NULL), 0) AS "onFace",
      COALESCE((SELECT SUM((t.planned_qty - t.actual_qty) * CASE
          WHEN t.to_pack_type IS NOT NULL AND t.to_pack_type <> t.pack_type
            AND COALESCE(t.replenishment_phase, '') <> 'Replenishment Put Phase'
          THEN COALESCE(NULLIF(tp.uom_qty, 0), 1) ELSE 1 END) FROM tasks t
        LEFT JOIN product_pack_types tp ON tp.product_id = t.product_id AND tp.pack_type = t.pack_type
        WHERE t.target_location_id = c.location_id AND t.product_id = c.product_id
          AND t.task_type = 'Replenishment' AND t.status IN ('Pending','Started')), 0) AS "openQty"
    FROM location_product_capacity c
    JOIN locations l ON l.id = c.location_id
    JOIN products p ON p.id = c.product_id
    LEFT JOIN product_pack_types ppt ON ppt.product_id = c.product_id AND ppt.pack_type = c.pack_type
    WHERE l.warehouse_id = ${warehouseId} AND l.is_active AND c.max_qty > 0
    ORDER BY l.walking_path_priority, l.code`,
  );
  const needs: PickFaceNeed[] = [];
  for (const r of rows) {
    const per = Number(r.per);
    const have = Number(r.onFace) + Number(r.openQty);
    if (have > 0 && have >= Number(r.minQty) * per) continue;
    const toReplenish = Number(r.maxQty) * per - have;
    if (toReplenish > 0)
      needs.push({ productId: r.productId, sku: r.sku, locationId: r.locationId, toReplenish });
  }
  return { needs, productIds: new Set(rows.map((r) => r.productId)) };
}

/** The product's pick face: a Target / Picking location already holding it, else any Target location. */
export async function pickFaceFor(tx: Tx, warehouseId: string, productId: string): Promise<string | null> {
  const holding = await dbGet<{ id: string }>(
    tx,
    sql`SELECT l.id FROM inventory i JOIN locations l ON l.id = i.location_id
    WHERE i.product_id = ${productId} AND i.warehouse_id = ${warehouseId} AND (l.replenishment_type = 'Target' OR l.area_type = 'Picking')
    ORDER BY l.walking_path_priority NULLS FIRST, l.id LIMIT 1`,
  );
  if (holding) return holding.id;
  return (
    (
      await dbGet<{ id: string }>(
        tx,
        sql`SELECT id FROM locations WHERE warehouse_id = ${warehouseId} AND replenishment_type = 'Target' AND is_active ORDER BY walking_path_priority NULLS FIRST, id LIMIT 1`,
      )
    )?.id ?? null
  );
}

/** The product's largest pack type above one unit (e.g. Case of 24), if any. */
export async function higherPackOf(
  tx: Tx,
  productId: string,
): Promise<{ packType: string; uomQty: number } | null> {
  return (
    (await dbGet<{ packType: string; uomQty: number }>(
      tx,
      sql`SELECT pack_type AS "packType", uom_qty AS "uomQty" FROM product_pack_types
    WHERE product_id = ${productId} AND uom_qty > 1 ORDER BY uom_qty DESC LIMIT 1`,
    )) ?? null
  );
}

/** Units in one `packType` of the product (1 for the primary or an unknown pack type). */
export async function unitsPerPack(tx: Tx, productId: string, packType: string): Promise<number> {
  return (
    (
      await dbGet<{ n: number }>(
        tx,
        sql`SELECT uom_qty AS n FROM product_pack_types WHERE product_id = ${productId} AND pack_type = ${packType} LIMIT 1`,
      )
    )?.n ?? 1
  );
}

interface ReplenPlan {
  readonly productId: string;
  readonly source: InventoryRow;
  /** In `packType` units. */
  readonly qty: number;
  readonly target: string;
  readonly packType: string;
  readonly toPackType: string | null;
  readonly lpSwap: boolean;
}

export interface CreateReplenishmentJobInput {
  readonly warehouseId: string;
  readonly jobTypeId: string;
  readonly waveId?: string | null;
  readonly waveNo?: string | null;
  readonly ruleName?: string | null;
  readonly waveRuleId?: string | null;
  readonly priority?: Priority;
  readonly assigneeUserId?: string | null;
  readonly now?: Date;
  /**
   * F-24 manual run: only these pick face locations. A face (location and product) that already
   * has an open (Pending or Started) replenishment task is skipped, so a second run never adds a
   * task beside the open one.
   */
  readonly onlyLocationIds?: readonly string[];
}

export interface ReplenishmentSkip {
  readonly sku: string;
  readonly reason: string;
  /** The pick face, when there is one. */
  readonly locationId?: string | null;
}

export interface CreateReplenishmentJobResult {
  readonly jobId: string | null;
  readonly taskCount: number;
  readonly skipped: readonly ReplenishmentSkip[];
}

export const OPEN_TASK_REASON = 'A replenishment task is already open for this pick face';

/** `location:product` of every pick face in `locationIds` with an open replenishment task. */
export async function openReplenishmentFaces(
  tx: Tx,
  locationIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (locationIds.length === 0) return new Set();
  const rows = await tx
    .selectDistinct({ locationId: schema.tasks.targetLocationId, productId: schema.tasks.productId })
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.taskType, 'Replenishment'),
        inArray(schema.tasks.status, ['Pending', 'Started']),
        inArray(schema.tasks.targetLocationId, [...locationIds]),
      ),
    );
  return new Set(rows.map((r) => `${r.locationId}:${r.productId}`));
}

export async function createReplenishmentJob(
  tx: Tx,
  ctx: DomainCtx,
  input: CreateReplenishmentJobInput,
): Promise<CreateReplenishmentJobResult> {
  const jobType = (
    await tx.select().from(schema.jobTypes).where(eq(schema.jobTypes.id, input.jobTypeId)).limit(1)
  )[0];
  if (!jobType || jobType.operationType !== 'Replenishment')
    throw new DomainError('VALIDATION', 'Choose a replenishment job type.');
  const settings = parseSettings(jobTypeSettingsSchema, jobType.settings).replenishment;
  // F-80: a location min / max decides which pick faces get stock. Products without one keep the
  // product-level target and its pick face.
  const capacity = await capacityReplenishmentNeeds(tx, input.warehouseId);
  const targets: PickFaceNeed[] = [...capacity.needs];
  for (const t of await dynamicReplenishmentTargets(tx, input.warehouseId, { onlyNeeded: true })) {
    if (capacity.productIds.has(t.productId)) continue;
    targets.push({
      productId: t.productId,
      sku: t.sku,
      locationId: await pickFaceFor(tx, input.warehouseId, t.productId),
      toReplenish: t.toReplenish,
    });
  }
  const plans: ReplenPlan[] = [];
  const skipped: ReplenishmentSkip[] = [];
  const only = input.onlyLocationIds ? new Set(input.onlyLocationIds) : null;
  const open = only ? await openReplenishmentFaces(tx, [...only]) : new Set<string>();
  // Units of each source bucket already planned in this run, so two faces never share them.
  const used = new Map<string, number>();
  const plan = (p: ReplenPlan, units: number) => {
    plans.push(p);
    used.set(p.source.id, (used.get(p.source.id) ?? 0) + units);
  };
  for (const target of targets) {
    const face = target.locationId;
    if (only && (!face || !only.has(face))) continue;
    if (!face) {
      skipped.push({ sku: target.sku, reason: 'No pick face location' });
      continue;
    }
    if (open.has(`${face}:${target.productId}`)) {
      skipped.push({ sku: target.sku, reason: OPEN_TASK_REASON, locationId: face });
      continue;
    }
    const higher = settings.allowHigherPackTypeConversion ? await higherPackOf(tx, target.productId) : null;
    let need = target.toReplenish;
    for (const source of await replenishmentSources(
      tx,
      input.warehouseId,
      target.productId,
      settings.algorithmMethod,
    )) {
      if (need <= 0) break;
      if (source.locationId === face) continue;
      const free = freeQty(source) - (used.get(source.id) ?? 0);
      if (free <= 0) continue;
      // LP swap: the whole reserve LP is needed (or only full LPs may be picked), so the LP moves as is.
      if (
        source.lpId &&
        (settings.onlyPickFullLp || (settings.enableLpSwap && free <= need && free === source.onHand))
      ) {
        plan(
          {
            productId: target.productId,
            source,
            qty: free,
            target: face,
            packType: source.packType,
            toPackType: null,
            lpSwap: settings.enableLpSwap,
          },
          free,
        );
        need -= free;
        continue;
      }
      let take = Math.min(need, free);
      // Pack-type conversion: pick full higher packs from reserve, break them down at the face.
      if (higher && higher.packType !== source.packType && take >= higher.uomQty) {
        const packs = Math.floor(take / higher.uomQty);
        plan(
          {
            productId: target.productId,
            source,
            qty: packs,
            target: face,
            packType: higher.packType,
            toPackType: source.packType,
            lpSwap: false,
          },
          packs * higher.uomQty,
        );
        need -= packs * higher.uomQty;
        take -= packs * higher.uomQty;
        if (settings.pickFullPack || take <= 0) continue;
      }
      plan(
        {
          productId: target.productId,
          source,
          qty: take,
          target: face,
          packType: source.packType,
          toPackType: null,
          lpSwap: false,
        },
        take,
      );
      need -= take;
    }
    if (need === target.toReplenish)
      skipped.push({ sku: target.sku, reason: 'No reserve stock to replenish from', locationId: face });
  }
  if (plans.length === 0) return { jobId: null, taskCount: 0, skipped };
  const start = (input.now ?? new Date()).getTime() + HOUR_MS;
  const job = (
    await tx
      .insert(schema.jobs)
      .values({
        id: crypto.randomUUID(),
        code: await next(tx, 'job'),
        warehouseId: input.warehouseId,
        clientId: null,
        jobType: jobType.code,
        jobTypeId: jobType.id,
        operationType: 'Replenishment',
        status: 'Pending',
        priority: input.priority ?? 'None',
        assignedToUserId: input.assigneeUserId ?? null,
        waveId: input.waveId ?? null,
        waveNumber: input.waveNo ?? null,
        ruleName: input.ruleName ?? null,
        waveRuleId: input.waveRuleId ?? null,
        plannedStartAt: new Date(start).toISOString(),
        plannedEndAt: new Date(start + HOUR_MS).toISOString(),
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning()
  )[0];
  await recordCreate(tx, ctx, { entityType: 'job', entityId: job.id, entityCode: job.code });
  let taskNo = await nextTaskNo(tx);
  const phase = settings.flow === 'Direct Put' ? 'Direct Put' : 'Replenishment Pick Phase';
  await forEachSeq(plans, async (p, i) => {
    await tx.insert(schema.tasks).values({
      taskNo: taskNo++,
      jobId: job.id,
      warehouseId: input.warehouseId,
      clientId: p.source.clientId,
      taskType: 'Replenishment',
      status: 'Pending',
      priority: input.priority ?? 'None',
      sequence: i + 1,
      productId: p.productId,
      packType: p.packType,
      toPackType: p.toPackType,
      plannedQty: p.qty,
      lpSwap: p.lpSwap,
      packTypeConversionApplied: p.toPackType !== null,
      sourceLocationId: p.source.locationId,
      sourceLpId: p.source.lpId,
      targetLocationId: p.target,
      lotNumber: p.source.lotNumber,
      expiryDate: p.source.expiryDate,
      productionDate: p.source.productionDate,
      replenishmentPhase: phase,
      assigneeUserId: input.assigneeUserId ?? null,
      plannedStartAt: new Date(start).toISOString(),
      plannedFinishAt: new Date(start + (i + 1) * MINUTE_MS).toISOString(),
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    });
  });
  await rollupJob(tx, ctx, job.id);
  return { jobId: job.id, taskCount: plans.length, skipped };
}

async function lpSwapEnabled(tx: Tx, jobId: string | null): Promise<boolean> {
  if (!jobId) return false;
  const row = await dbGet<{ settings: string | null }>(
    tx,
    sql`SELECT jt.settings AS settings FROM jobs j JOIN job_types jt ON jt.id = j.job_type_id WHERE j.id = ${jobId}`,
  );
  if (!row?.settings) return false;
  try {
    return parseSettings(
      jobTypeSettingsSchema,
      typeof row.settings === 'string' ? JSON.parse(row.settings) : row.settings,
    ).replenishment.enableLpSwap;
  } catch {
    return false;
  }
}

async function sourceBucket(tx: Tx, task: TaskRow): Promise<InventoryRow> {
  if (!task.productId || !task.sourceLocationId)
    throw new DomainError('INVALID_STATE', `Replenishment task ${task.taskNo} has no source.`);
  const rows = (
    await tx
      .select()
      .from(schema.inventory)
      .where(
        and(
          eq(schema.inventory.productId, task.productId),
          eq(schema.inventory.locationId, task.sourceLocationId),
          eq(schema.inventory.status, 'Stock'),
          task.sourceLpId
            ? eq(schema.inventory.lpId, task.sourceLpId)
            : sql`${schema.inventory.lpId} IS NULL`,
          task.lotNumber ? eq(schema.inventory.lotNumber, task.lotNumber) : sql`1 = 1`,
        ),
      )
  )
    .filter((b) => freeQty(b) > 0)
    .sort((a, b) => freeQty(b) - freeQty(a));
  const bucket = rows[0];
  if (!bucket)
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      `No free stock left at the source of replenishment task ${task.taskNo}.`,
    );
  return bucket;
}

export const executeReplenishment: TaskHandler = async (tx, ctx, task, input): Promise<TaskExecution> => {
  assertExecutable(task);
  const remaining = task.plannedQty - task.actualQty;
  const bucket = await sourceBucket(tx, task);
  // A pack-converted task counts in its higher pack (e.g. Case of 24); the ledger moves units.
  const per =
    task.productId && task.packType && task.packType !== bucket.packType
      ? await unitsPerPack(tx, task.productId, task.packType)
      : 1;
  const freePacks = Math.floor(freeQty(bucket) / per);
  const qty = input.qty ?? Math.min(remaining, freePacks);
  assertQty(qty, Math.min(remaining, freePacks), 'Replenished');
  const units = qty * per;
  const target = await getLocation(tx, input.targetLocationId);
  // The API sends targetLpId null when none is chosen.
  const lpSwap = Boolean(
    task.sourceLpId &&
    !input.targetLpId &&
    units === bucket.onHand &&
    (task.lpSwap || task.replenishmentPhase !== 'Replenishment Pick Phase'),
  );
  const converted = Boolean(
    task.packTypeConversionApplied || (task.toPackType && task.toPackType !== task.packType),
  );
  const toPackType = task.toPackType && task.toPackType !== bucket.packType ? task.toPackType : undefined;
  const toLpId = lpSwap ? bucket.lpId : (input.targetLpId ?? null);
  const lpHoldsOnlyThis =
    lpSwap && bucket.lpId
      ? ((
          await dbGet<{ n: number }>(
            tx,
            sql`SELECT COUNT(*) AS n FROM inventory WHERE lp_id = ${bucket.lpId} AND on_hand > 0 AND id <> ${bucket.id}`,
          )
        )?.n ?? 0) === 0
      : false;
  if (units > 0 && lpSwap && bucket.lpId && lpHoldsOnlyThis && !toPackType) {
    // LP swap: the whole LP moves into the target location.
    await moveLp(tx, ctx, {
      lpId: bucket.lpId,
      toLocationId: target.id,
      type: 'Replenishment',
      refs: { jobId: task.jobId, taskId: task.id },
    });
  } else if (units > 0) {
    await move(tx, ctx, {
      inventoryId: bucket.id,
      qty: units,
      toLocationId: target.id,
      toLpId: lpSwap && !lpHoldsOnlyThis ? null : toLpId,
      toPackType,
      type: 'Replenishment',
      refs: { jobId: task.jobId, taskId: task.id },
    });
  }
  await completeTask(tx, ctx, task, { doneQty: qty, targetLocationId: target.id, targetLpId: toLpId });
  await tx
    .update(schema.tasks)
    .set({ lpSwap, packTypeConversionApplied: converted })
    .where(eq(schema.tasks.id, task.id));
  if (
    task.replenishmentPhase === 'Replenishment Pick Phase' &&
    units > 0 &&
    task.targetLocationId &&
    task.targetLocationId !== target.id
  ) {
    // LP swap (job-type setting): units carried on an LP / tote are put away as the whole LP.
    const putLpSwap = lpSwap || Boolean(toLpId && (await lpSwapEnabled(tx, task.jobId)));
    await tx.insert(schema.tasks).values({
      taskNo: await nextTaskNo(tx),
      jobId: task.jobId,
      warehouseId: task.warehouseId,
      clientId: task.clientId,
      taskType: 'Replenishment',
      status: 'Pending',
      priority: task.priority,
      sequence: task.sequence,
      productId: task.productId,
      packType: task.toPackType ?? bucket.packType,
      plannedQty: units,
      sourceLocationId: target.id,
      sourceLpId: toLpId,
      targetLocationId: task.targetLocationId,
      lotNumber: task.lotNumber,
      expiryDate: task.expiryDate,
      productionDate: task.productionDate,
      replenishmentPhase: 'Replenishment Put Phase',
      assigneeUserId: task.assigneeUserId,
      lpSwap: putLpSwap,
      packTypeConversionApplied: converted,
      plannedStartAt: task.plannedStartAt,
      plannedFinishAt: task.plannedFinishAt,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    });
  }
  return { taskId: task.id, doneQty: qty, shortQty: Math.max(0, remaining - qty), resolutionJobId: null };
};

/** Cancels the open replenishment tasks of a job set (used by Delete-if-not-started). */
export async function openReplenishmentTaskIds(tx: Tx, jobIds: readonly string[]): Promise<string[]> {
  if (jobIds.length === 0) return [];
  return (
    await tx
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(
        and(
          inArray(schema.tasks.jobId, [...jobIds]),
          eq(schema.tasks.taskType, 'Replenishment'),
          ne(schema.tasks.status, 'Completed'),
        ),
      )
  ).map((r) => r.id);
}

/**
 * Order allocation (BUILD_PLAN F5 `allocation.ts`).
 *
 * Rules of the warehouse's active Allocation algorithm are evaluated in If / If-else order:
 *   1. order conditions select the rule (first match wins);
 *   2. inventory conditions filter the candidate buckets;
 *   3. order-by ranks the rest (default FEFO).
 * Misses are written to `order_line_shortages` and `allocation_exceptions` with the Logiwa
 * explanation strings.
 */
import { and, eq, gt, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { asc } from '@/server/db/order';
import type { OrderByClause, RuleCondition } from '@/lib/domain-types';
import * as schema from '@/server/db/schema';
import { recordLine, recordUpdate } from './change-log';
import { evaluateConditions } from './conditions';
import { DomainError, describeError } from './errors';
import { bucketFacts, orderFacts, sortByClauses, type OrderLineRow, type OrderRow } from './facts';
import { planFullLps, rankByPackType, splitAllocationPreferences } from './allocation-preferences';
import { allocate, releaseAllocation } from './ledger/allocations';
import { notCountLocked } from './ledger/count-locks';
import { ACTIVE_ALLOCATION_STATUSES, type InventoryRow } from './ledger/bucket';
import type { LocationRow } from './ledger/rules';
import { stateMachines } from './state-machines';
import { orderTypeFlags } from './so-type-flags';
// Runtime-only use (inside allocateOne), so the orders ⇄ allocation module cycle is safe.
import { createBackorder } from './orders/commands';
import { explodeKitLines, kitParentIds, removeIdleKitChildren, syncKitParents } from './kit-to-order';
import { checkScope, nowIso, type BulkResult, type DomainCtx, type Tx } from './types';
import { chunked, dbGet, findSeq, mapSeq, withWriteTx } from '@/server/db/sql';

export { evaluateConditions } from './conditions';

export const MANUAL_ALLOCATION = 'Manual Allocation';
export const EXPLANATION_SHORTAGE = 'Shortage';
export const EXPLANATION_OUT_OF_STOCK = 'Order bypassed: All items are currently out of stock';
export const eliminatedBy = (ruleNames: readonly string[]): string =>
  `Eliminated by '${ruleNames.join("', '")}' Condition(s)`;

export interface AllocationRule {
  readonly name: string;
  readonly conditions: readonly RuleCondition[];
  readonly inventoryConditions: readonly RuleCondition[];
  readonly orderBy: readonly OrderByClause[];
}

export const DEFAULT_ALLOCATION_RULE: AllocationRule = {
  name: 'Default',
  conditions: [],
  inventoryConditions: [
    { field: 'inventoryDamageReason', comparator: 'isEmpty', value: null },
    { field: 'isAllowOnlyDamaged', comparator: 'equals', value: false },
  ],
  // FEFO first, then pick faces before bulk / reserve storage (F-81): replenishment keeps the
  // oldest stock on the pick face, so picking from it never needs a trip to bulk.
  orderBy: [
    { field: 'inventoryExpiryDate', dir: 'asc' },
    { field: 'isPickFace', dir: 'desc' },
    { field: 'inventoryReceivingDate', dir: 'asc' },
    { field: 'walkingPathPriority', dir: 'asc' },
  ],
};

export interface LoadedAlgorithm {
  readonly id: string | null;
  readonly name: string;
  readonly rules: readonly AllocationRule[];
}

export async function loadAllocationAlgorithm(
  tx: Tx,
  warehouseId: string,
  algorithmId?: string | null,
): Promise<LoadedAlgorithm> {
  const a = schema.algorithms;
  const algo = algorithmId
    ? (await tx.select().from(a).where(eq(a.id, algorithmId)).limit(1))[0]
    : (
        await tx
          .select()
          .from(a)
          .where(and(eq(a.warehouseId, warehouseId), eq(a.kind, 'Allocation'), eq(a.status, 'Active')))
          .orderBy(asc(a.createdAt))
          .limit(1)
      )[0];
  if (algorithmId && (!algo || algo.kind !== 'Allocation'))
    throw new DomainError('NOT_FOUND', 'Allocation algorithm not found');
  if (!algo) return { id: null, name: 'Default', rules: [DEFAULT_ALLOCATION_RULE] };
  const rules = (
    await tx
      .select()
      .from(schema.algorithmRules)
      .where(and(eq(schema.algorithmRules.algorithmId, algo.id), eq(schema.algorithmRules.isActive, true)))
      .orderBy(asc(schema.algorithmRules.sequence))
  ).map((r) => ({
    name: r.name,
    conditions: r.conditions,
    inventoryConditions: r.inventoryConditions ?? [],
    orderBy: r.orderBy.length > 0 ? r.orderBy : DEFAULT_ALLOCATION_RULE.orderBy,
  }));
  return { id: algo.id, name: algo.name, rules: rules.length > 0 ? rules : [DEFAULT_ALLOCATION_RULE] };
}

/** A free stock bucket with the location and LP facts allocation rules read. */
export interface AllocationCandidate {
  readonly bucket: InventoryRow;
  readonly location: LocationRow;
  readonly lpNumber: string | null;
}
type Candidate = AllocationCandidate;

async function candidates(
  tx: Tx,
  order: OrderRow,
  line: OrderLineRow,
  excludeLocationIds: readonly string[] = [],
): Promise<Candidate[]> {
  const i = schema.inventory;
  const l = schema.locations;
  const conds = [
    eq(i.warehouseId, order.warehouseId),
    eq(i.clientId, order.clientId),
    eq(i.productId, line.productId),
    eq(i.status, 'Stock'),
    gt(sql`${i.onHand} - ${i.allocated}`, 0),
    eq(l.isActive, true),
    eq(l.isLocked, false),
    eq(l.preventAllocation, false),
    isNull(i.damageReason),
    notCountLocked(l.id),
  ];
  if (line.lotNumber) conds.push(eq(i.lotNumber, line.lotNumber));
  if (line.expiryDate) conds.push(eq(i.expiryDate, line.expiryDate));
  if (line.productionDate) conds.push(eq(i.productionDate, line.productionDate));
  if (line.pinnedLocationId) conds.push(eq(i.locationId, line.pinnedLocationId));
  if (line.pinnedLpId) conds.push(eq(i.lpId, line.pinnedLpId));
  if (excludeLocationIds.length > 0) conds.push(notInArray(i.locationId, [...excludeLocationIds]));
  return await tx
    .select({ bucket: i, location: l, lpNumber: schema.licensePlates.number })
    .from(i)
    .innerJoin(l, eq(l.id, i.locationId))
    .leftJoin(schema.licensePlates, eq(schema.licensePlates.id, i.lpId))
    .where(and(...conds));
}

const remainingNeed = (line: OrderLineRow): number =>
  line.quantity - line.cancelledQuantity - line.allocatedQuantity;

interface PlannedSlice {
  readonly line: OrderLineRow;
  readonly inventoryId: string;
  readonly qty: number;
}
interface LinePlan {
  readonly line: OrderLineRow;
  readonly need: number;
  readonly slices: readonly PlannedSlice[];
  readonly short: number;
}

/** What a rule plans stock for: a shipment order line or a work order component. */
export type AllocationTarget = Pick<OrderLineRow, 'productId' | 'packType'>;

export interface PlannedTake<C> {
  readonly candidate: C;
  readonly qty: number;
}

/**
 * Applies one allocation rule to the candidate buckets of one product: inventory conditions
 * filter, order-by ranks, pack-type preferences re-rank, then `need` is filled in ranking order
 * (whole LPs only when the rule says so). `used` holds quantities already planned in this run
 * and is updated. `ranked` is every eligible candidate in the rule's order. Shared by shipment order lines and work order components, so both honour the
 * same algorithm.
 */
export async function planCandidates<C extends AllocationCandidate>(
  tx: Tx,
  target: AllocationTarget,
  rule: AllocationRule,
  candidates: readonly C[],
  need: number,
  used: Map<string, number>,
): Promise<{ ranked: C[]; takes: PlannedTake<C>[]; short: number }> {
  // Pack-type / full-LP preferences are line-dependent, so they are split from the bucket filters (M12).
  const { conditions: filters, prefs } = splitAllocationPreferences(rule.inventoryConditions);
  const eligible = candidates.filter((c) =>
    evaluateConditions(filters, bucketFacts(c.bucket, c.location, c.lpNumber)),
  );
  const ranked = await rankByPackType(
    tx,
    target,
    sortByClauses(eligible, rule.orderBy, (c) => bucketFacts(c.bucket, c.location, c.lpNumber)),
    prefs,
  );
  const takes: PlannedTake<C>[] = [];
  if (prefs.onlyAllocateFullLps) {
    let taken = 0;
    for (const s of await planFullLps(tx, target, ranked, need, used)) {
      used.set(s.candidate.bucket.id, (used.get(s.candidate.bucket.id) ?? 0) + s.qty);
      takes.push(s);
      taken += s.qty;
    }
    return { ranked, takes, short: need - taken };
  }
  let left = need;
  for (const c of ranked) {
    if (left <= 0) break;
    const free = c.bucket.onHand - c.bucket.allocated - (used.get(c.bucket.id) ?? 0);
    if (free <= 0) continue;
    const take = Math.min(free, left);
    used.set(c.bucket.id, (used.get(c.bucket.id) ?? 0) + take);
    takes.push({ candidate: c, qty: take });
    left -= take;
  }
  return { ranked, takes, short: left };
}

async function planLine(
  tx: Tx,
  order: OrderRow,
  line: OrderLineRow,
  rule: AllocationRule,
  used: Map<string, number>,
  exclude: readonly string[] = [],
): Promise<LinePlan> {
  const need = remainingNeed(line);
  const plan = await planCandidates(tx, line, rule, await candidates(tx, order, line, exclude), need, used);
  const slices = plan.takes.map((t) => ({ line, inventoryId: t.candidate.bucket.id, qty: t.qty }));
  return { line, need, slices, short: plan.short };
}

/**
 * Kit to Order component lines keep whole kits only: when one component falls short, the others
 * give back what would not complete a kit, so the kit line and its components always agree.
 */
function wholeKitPlans(plans: readonly LinePlan[]): LinePlan[] {
  const groups = new Map<string, LinePlan[]>();
  for (const p of plans)
    if (p.line.kitParentLineId)
      groups.set(p.line.kitParentLineId, [...(groups.get(p.line.kitParentLineId) ?? []), p]);
  if (groups.size === 0) return [...plans];
  const keep = new Map<string, number>();
  for (const group of groups.values()) {
    const per = (p: LinePlan) => Math.max(1, p.line.kitComponentQty ?? 1);
    const planned = (p: LinePlan) => p.slices.reduce((s, x) => s + x.qty, 0);
    const kits = Math.min(...group.map((p) => Math.floor((p.line.allocatedQuantity + planned(p)) / per(p))));
    for (const p of group) keep.set(p.line.id, Math.max(0, kits * per(p) - p.line.allocatedQuantity));
  }
  return plans.map((p) => {
    const limit = keep.get(p.line.id);
    if (limit === undefined) return p;
    let left = limit;
    const slices: PlannedSlice[] = [];
    for (const x of p.slices) {
      if (left <= 0) break;
      const qty = Math.min(x.qty, left);
      slices.push({ ...x, qty });
      left -= qty;
    }
    return { ...p, slices, short: p.need - (limit - left) };
  });
}

/** Free undamaged stock of a product in the warehouse, ignoring rule filters. */
async function stockSummary(
  tx: Tx,
  order: OrderRow,
  productId: string,
): Promise<{ free: number; damaged: number; onHand: number }> {
  const i = schema.inventory;
  const row = (
    await tx
      .select({
        onHand: sql<number>`COALESCE(SUM(${i.onHand}), 0)`,
        damaged: sql<number>`COALESCE(SUM(${i.damaged}), 0)`,
        free: sql<number>`COALESCE(SUM(CASE WHEN ${i.status} = 'Stock' AND ${i.damageReason} IS NULL THEN ${i.onHand} - ${i.allocated} ELSE 0 END), 0)`,
      })
      .from(i)
      .where(
        and(eq(i.warehouseId, order.warehouseId), eq(i.clientId, order.clientId), eq(i.productId, productId)),
      )
      .limit(1)
  )[0];
  return {
    free: Number(row?.free ?? 0),
    damaged: Number(row?.damaged ?? 0),
    onHand: Number(row?.onHand ?? 0),
  };
}

export interface AllocateOrdersInput {
  readonly orderIds: readonly string[];
  readonly warehouseId: string;
  readonly algorithmId?: string | null;
  readonly waveId?: string | null;
  readonly waveNo?: string | null;
  readonly waveRuleName?: string | null;
  /** Display name of who ran it; defaults to ctx.source. */
  readonly runBy?: string;
  /** "full" (default): an order is allocated only when every line can be; "partial" keeps what fits. */
  readonly mode?: 'full' | 'partial';
}

export interface AllocateOrdersResult extends BulkResult {
  readonly allocated: readonly string[];
  readonly shortage: readonly string[];
  readonly exceptions: number;
}

interface RunInfo {
  readonly input: AllocateOrdersInput;
  readonly algo: LoadedAlgorithm;
  readonly runBy: string;
  readonly waveNo: string;
}

async function writeException(
  tx: Tx,
  run: RunInfo,
  order: OrderRow,
  explanation: string,
  rule: string | null,
  extra: { productId?: string; inventoryQty?: number; lineQty?: number } = {},
): Promise<void> {
  await tx.insert(schema.allocationExceptions).values({
    orderId: order.id,
    waveId: run.input.waveId ?? null,
    waveNo: run.waveNo,
    waveRuleName: run.input.waveRuleName ?? null,
    algorithmName: run.algo.name,
    algorithmRuleName: rule,
    shortageProductId: extra.productId ?? null,
    inventoryUomQty: extra.inventoryQty ?? null,
    orderLineQty: extra.lineQty ?? null,
    explanation,
    runBy: run.runBy,
    warehouseId: order.warehouseId,
    clientId: order.clientId,
  });
}

export interface RecordExceptionInput {
  readonly orderId: string;
  readonly warehouseId: string;
  readonly clientId: string | null;
  readonly waveId: string | null;
  readonly waveNo: string;
  readonly waveRuleName: string | null;
  readonly explanation: string;
  readonly runBy: string;
  readonly algorithmName?: string | null;
  readonly algorithmRuleName?: string | null;
}

/**
 * Writes `allocation_exceptions` rows (same shape `allocateOrders` writes), e.g. wave execution's
 * "Eliminated by Job Type '…' Condition(s)" (docs/requests/fulfillment-jobs.md REQ-2).
 */
export async function recordExceptions(tx: Tx, inputs: readonly RecordExceptionInput[]): Promise<void> {
  const rows = inputs.map((input) => {
    if (!input.clientId)
      throw new DomainError('VALIDATION', "An allocation exception needs the order's client.");
    return {
      orderId: input.orderId,
      waveId: input.waveId,
      waveNo: input.waveNo,
      waveRuleName: input.waveRuleName,
      algorithmName: input.algorithmName ?? null,
      algorithmRuleName: input.algorithmRuleName ?? null,
      explanation: input.explanation,
      runBy: input.runBy,
      warehouseId: input.warehouseId,
      clientId: input.clientId,
    };
  });
  for (const batch of chunked(rows)) await tx.insert(schema.allocationExceptions).values(batch);
}

export const recordException = async (tx: Tx, input: RecordExceptionInput): Promise<void> =>
  await recordExceptions(tx, [input]);

export const MANUAL_ALLOCATION_WORK_ORDER = 'Manual Allocation - Work Order';
export const WORK_ORDER_ALGORITHM_NAME = 'Work order components';

export interface RecordWorkOrderExceptionInput {
  readonly workOrder: { readonly id: string; readonly warehouseId: string; readonly clientId: string };
  readonly productId: string;
  readonly inventoryQty: number;
  readonly requiredQty: number;
  /** Defaults to "Manual Allocation - Work Order". */
  readonly waveNo?: string;
  readonly explanation: string;
}

/** Short-component row for work-order allocation (docs/requests/work-orders-kitting.md REQ-2). */
export async function recordWorkOrderException(
  tx: Tx,
  ctx: DomainCtx,
  input: RecordWorkOrderExceptionInput,
): Promise<void> {
  await tx.insert(schema.allocationExceptions).values({
    orderId: input.workOrder.id,
    waveId: null,
    waveNo: input.waveNo || MANUAL_ALLOCATION_WORK_ORDER,
    waveRuleName: null,
    algorithmName: WORK_ORDER_ALGORITHM_NAME,
    algorithmRuleName: null,
    shortageProductId: input.productId,
    inventoryUomQty: input.inventoryQty,
    orderLineQty: input.requiredQty,
    explanation: input.explanation,
    runBy: ctx.source,
    warehouseId: input.workOrder.warehouseId,
    clientId: input.workOrder.clientId,
  });
}

async function setOrderStatus(
  tx: Tx,
  ctx: DomainCtx,
  order: OrderRow,
  status: OrderRow['status'],
): Promise<void> {
  if (order.status === status) return;
  const next = stateMachines.shipmentOrder.transition(order.status, status);
  const after = (
    await tx
      .update(schema.shipmentOrders)
      .set({ status: next, updatedBy: ctx.userId, version: sql`${schema.shipmentOrders.version} + 1` })
      .where(eq(schema.shipmentOrders.id, order.id))
      .returning()
  )[0];
  await recordUpdate(tx, ctx, {
    entityType: 'shipment_order',
    entityId: order.id,
    entityCode: order.code,
    before: { status: order.status },
    after: { status: after.status },
  });
}

/** Logs "SKU -> Allocated Qty is modified. a --> b" on the order (REQ-R4-1, Logiwa AllocatedUOMQuantity). */
async function logLineAllocation(
  tx: Tx,
  ctx: DomainCtx,
  order: OrderRow,
  lineId: string,
  before: number,
  after: number,
): Promise<void> {
  if (before === after) return;
  const row = (
    await tx
      .select({ sku: schema.products.sku })
      .from(schema.orderLines)
      .innerJoin(schema.products, eq(schema.products.id, schema.orderLines.productId))
      .where(eq(schema.orderLines.id, lineId))
      .limit(1)
  )[0];
  await recordLine(tx, ctx, {
    entityType: 'shipment_order',
    entityId: order.id,
    entityCode: order.code,
    lineEntityType: 'order_line',
    lineEntityId: lineId,
    lineLabel: row?.sku ?? 'Line',
    field: 'allocatedQuantity',
    from: before,
    to: after,
  });
}

/** Commits planned slices: allocation rows, ledger Allocation txns, line allocated qty. */
async function commitSlices(
  tx: Tx,
  ctx: DomainCtx,
  order: OrderRow,
  slices: readonly PlannedSlice[],
  meta: {
    algorithmId: string | null;
    algorithmName: string;
    ruleName: string;
    waveId?: string | null;
    jobId?: string | null;
  },
): Promise<void> {
  const perLine = new Map<string, number>();
  for (const s of slices) {
    await allocate(tx, ctx, {
      inventoryId: s.inventoryId,
      qty: s.qty,
      orderId: order.id,
      orderLineId: s.line.id,
      algorithmId: meta.algorithmId,
      ruleName: meta.ruleName,
      waveId: meta.waveId,
      jobId: meta.jobId,
      refs: { algorithmName: meta.algorithmName, algorithmRuleName: meta.ruleName },
    });
    perLine.set(s.line.id, (perLine.get(s.line.id) ?? 0) + s.qty);
  }
  for (const [lineId, qty] of perLine) {
    const row = (
      await tx
        .update(schema.orderLines)
        .set({
          allocatedQuantity: sql`${schema.orderLines.allocatedQuantity} + ${qty}`,
          updatedBy: ctx.userId,
        })
        .where(eq(schema.orderLines.id, lineId))
        .returning({ q: schema.orderLines.allocatedQuantity })
    )[0];
    if (row) await logLineAllocation(tx, ctx, order, lineId, row.q - qty, row.q);
  }
}

async function recordShortages(
  tx: Tx,
  run: RunInfo,
  order: OrderRow,
  plans: readonly LinePlan[],
  ruleName: string,
): Promise<void> {
  const now = nowIso();
  const summaries = await mapSeq(plans, async (p) => ({
    plan: p,
    stock: await stockSummary(tx, order, p.line.productId),
  }));
  if (summaries.every((s) => s.stock.free <= 0))
    await writeException(tx, run, order, EXPLANATION_OUT_OF_STOCK, ruleName);
  for (const { plan, stock } of summaries) {
    if (plan.short <= 0) continue;
    const reason = stock.free < plan.need ? 'Insufficient Inventory' : 'No Eligible Stock Found';
    // Logiwa's "Missing triggered": a pick-short (missing log) on this order + product led here.
    const missingTriggered = Boolean(
      (
        await tx
          .select({ id: schema.missingLog.id })
          .from(schema.missingLog)
          .where(
            and(
              eq(schema.missingLog.orderId, order.id),
              eq(schema.missingLog.productId, plan.line.productId),
            ),
          )
          .limit(1)
      )[0],
    );
    const values = {
      orderId: order.id,
      orderLineId: plan.line.id,
      reason,
      missingTriggered,
      shortageQty: plan.short,
      freeQty: Math.max(0, stock.free),
      damagedQty: stock.damaged,
      onHandQty: stock.onHand,
      lastTrialAt: now,
      resolvedAt: null,
    } as const;
    await tx
      .insert(schema.orderLineShortages)
      .values(values)
      .onConflictDoUpdate({ target: schema.orderLineShortages.orderLineId, set: values });
    await writeException(tx, run, order, EXPLANATION_SHORTAGE, ruleName, {
      productId: plan.line.productId,
      inventoryQty: Math.max(0, stock.free),
      lineQty: plan.need,
    });
  }
}

async function resolveShortages(tx: Tx, orderId: string): Promise<void> {
  await tx
    .update(schema.orderLineShortages)
    .set({ resolvedAt: nowIso() })
    .where(and(eq(schema.orderLineShortages.orderId, orderId), isNull(schema.orderLineShortages.resolvedAt)));
}

/** Work order statuses that still have kits to build. */
export const BUILDING_WORK_ORDER_STATUSES = ['Open', 'Shortage', 'In Process'] as const;

/**
 * Kit products that open work orders are building for this order (Build for SO), with the codes of
 * those work orders (F-86).
 */
export async function kitsAwaitingWorkOrders(tx: Tx, orderId: string): Promise<Map<string, string[]>> {
  const wo = schema.workOrders;
  const rows = await tx
    .select({ code: wo.code, kitProductId: wo.kitProductId })
    .from(wo)
    .where(
      and(
        eq(wo.shipmentOrderId, orderId),
        eq(wo.buildFor, 'SO'),
        inArray(wo.status, [...BUILDING_WORK_ORDER_STATUSES]),
      ),
    )
    .orderBy(asc(wo.code));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.kitProductId, [...(out.get(r.kitProductId) ?? []), r.code]);
  return out;
}

export const awaitingWorkOrderExplanation = (
  awaited: ReadonlyMap<string, readonly string[]>,
  productId: string,
) => {
  const codes = awaited.get(productId) ?? [];
  return `Waiting for work order${codes.length === 1 ? '' : 's'} ${codes.join(', ')} to build the kits`;
};

type OrderOutcome = 'allocated' | 'shortage';

async function allocateOne(tx: Tx, ctx: DomainCtx, run: RunInfo, orderId: string): Promise<OrderOutcome> {
  const order = (
    await tx.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, orderId)).limit(1)
  )[0];
  if (!order || order.deletedAt) throw new DomainError('NOT_FOUND', 'Shipment order not found');
  checkScope(ctx, order, 'Shipment order');
  if (order.warehouseId !== run.input.warehouseId)
    throw new DomainError('VALIDATION', `Order ${order.code} belongs to another warehouse.`);
  if (order.status !== 'Open' && order.status !== 'Shortage') {
    throw new DomainError(
      'INVALID_STATE',
      `Order ${order.code} is ${order.status}; only Open or Shortage orders can be allocated.`,
    );
  }
  if (order.workflowBlocked === 'Fully')
    throw new DomainError('INVALID_STATE', `Order ${order.code} is blocked by a workflow.`);
  // Kit to Order lines allocate through their component lines (F-01).
  const allLines = await explodeKitLines(
    tx,
    ctx,
    order,
    await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, order.id)),
  );
  const parents = kitParentIds(allLines);
  const lines = allLines.filter((l) => !parents.has(l.id) && remainingNeed(l) > 0);
  const facts = await orderFacts(tx, order, allLines);
  const rule = run.algo.rules.find((r) => evaluateConditions(r.conditions, facts));
  if (!rule) {
    await writeException(tx, run, order, eliminatedBy(run.algo.rules.map((r) => r.name)), null);
    if (order.status === 'Open') await setOrderStatus(tx, ctx, order, 'Shortage');
    return 'shortage';
  }
  const used = new Map<string, number>();
  // F-86: kit lines a work order is building for this order wait for that work order. They are not
  // allocatable (from any kit stock) until it completes, so the order is not Ready to Pick before its
  // kits exist; completing the work order re-runs this allocation.
  const awaited = await kitsAwaitingWorkOrders(tx, order.id);
  const plans = wholeKitPlans(
    await mapSeq(lines, async (line) =>
      awaited.has(line.productId) && !line.kitParentLineId
        ? { line, need: remainingNeed(line), slices: [], short: remainingNeed(line) }
        : await planLine(tx, order, line, rule, used),
    ),
  );
  const short = plans.some((p) => p.short > 0);
  const meta = {
    algorithmId: run.algo.id,
    algorithmName: run.algo.name,
    ruleName: rule.name,
    waveId: run.input.waveId,
  };
  // Shipment Order Type: "Allow partial allocation" / "Create back order" keep what is available.
  const typeFlags = await orderTypeFlags(tx, order.orderTypeId);
  const keepPartial =
    run.input.mode === 'partial' ||
    typeFlags.has('allowPartialAllocation') ||
    typeFlags.has('createBackOrder');
  const slices = plans.flatMap((p) => p.slices);
  if (!short || keepPartial) {
    await commitSlices(tx, ctx, order, slices, meta);
    if (parents.size > 0) await syncKitParents(tx, ctx, order.id);
  }
  if (short) {
    await recordShortages(tx, run, order, plans, rule.name);
    for (const p of plans)
      if (p.short > 0 && awaited.has(p.line.productId) && !p.line.kitParentLineId)
        await writeException(
          tx,
          run,
          order,
          awaitingWorkOrderExplanation(awaited, p.line.productId),
          rule.name,
          {
            productId: p.line.productId,
            lineQty: p.need,
          },
        );
    await setOrderStatus(tx, ctx, order, 'Shortage');
    // "Create back order": the short quantity moves to <code>-BO<n>; the order itself is released to picking.
    if (typeFlags.has('createBackOrder') && slices.length > 0) {
      await createBackorder(tx, ctx, { orderId: order.id });
      return 'allocated';
    }
    return 'shortage';
  }
  await resolveShortages(tx, order.id);
  await setOrderStatus(tx, ctx, order, 'Ready to Pick');
  return 'allocated';
}

export async function allocateOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: AllocateOrdersInput,
): Promise<AllocateOrdersResult> {
  const algo = await loadAllocationAlgorithm(tx, input.warehouseId, input.algorithmId);
  const run: RunInfo = {
    input,
    algo,
    runBy: input.runBy ?? ctx.source,
    waveNo: input.waveNo ?? MANUAL_ALLOCATION,
  };
  const before =
    (await dbGet<{ n: number }>(tx, sql`SELECT COUNT(*) AS n FROM allocation_exceptions`))?.n ?? 0;
  const allocated: string[] = [];
  const shortage: string[] = [];
  const failed: { id: string; code: string; message: string }[] = [];
  for (const id of [...new Set(input.orderIds)]) {
    try {
      const outcome = await withWriteTx(tx, async (inner) => await allocateOne(inner, ctx, run, id));
      (outcome === 'allocated' ? allocated : shortage).push(id);
    } catch (error) {
      failed.push({ id, ...describeError(error) });
    }
  }
  const after =
    (await dbGet<{ n: number }>(tx, sql`SELECT COUNT(*) AS n FROM allocation_exceptions`))?.n ?? 0;
  return { succeeded: allocated, failed, allocated, shortage, exceptions: after - before };
}

/**
 * Allocates up to `qty` more of a line from stock outside `excludeLocationIds` (pick-short
 * resolution). Returns the allocated quantity.
 */
export async function reallocateLine(
  tx: Tx,
  ctx: DomainCtx,
  input: { orderLineId: string; excludeLocationIds: readonly string[]; jobId?: string | null },
): Promise<number> {
  const line = (
    await tx.select().from(schema.orderLines).where(eq(schema.orderLines.id, input.orderLineId)).limit(1)
  )[0];
  if (!line) throw new DomainError('NOT_FOUND', 'Order line not found');
  const order = (
    await tx.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, line.orderId)).limit(1)
  )[0];
  if (!order) throw new DomainError('NOT_FOUND', 'Shipment order not found');
  const algo = await loadAllocationAlgorithm(tx, order.warehouseId);
  const rule =
    (await findSeq(algo.rules, async (r) => evaluateConditions(r.conditions, await orderFacts(tx, order)))) ??
    DEFAULT_ALLOCATION_RULE;
  const plan = await planLine(tx, order, line, rule, new Map(), input.excludeLocationIds);
  await commitSlices(tx, ctx, order, plan.slices, {
    algorithmId: algo.id,
    algorithmName: algo.name,
    ruleName: rule.name,
    jobId: input.jobId,
  });
  if (line.kitParentLineId) await syncKitParents(tx, ctx, order.id);
  return plan.slices.reduce((s, x) => s + x.qty, 0);
}

/** Releases every unpicked allocation of an order. Picked stock stays committed. */
export async function deallocateOrder(tx: Tx, ctx: DomainCtx, order: OrderRow): Promise<number> {
  const allocs = await tx
    .select()
    .from(schema.inventoryAllocations)
    .where(
      and(
        eq(schema.inventoryAllocations.orderId, order.id),
        eq(schema.inventoryAllocations.status, 'Allocated'),
      ),
    );
  const perLine = new Map<string, number>();
  for (const a of allocs) {
    await releaseAllocation(tx, ctx, { allocationId: a.id });
    if (a.orderLineId) perLine.set(a.orderLineId, (perLine.get(a.orderLineId) ?? 0) + a.qty);
  }
  for (const [lineId, qty] of perLine) {
    const prev =
      (
        await tx
          .select({ q: schema.orderLines.allocatedQuantity })
          .from(schema.orderLines)
          .where(eq(schema.orderLines.id, lineId))
          .limit(1)
      )[0]?.q ?? 0;
    await tx
      .update(schema.orderLines)
      .set({
        allocatedQuantity: sql`GREATEST(${schema.orderLines.allocatedQuantity} - ${qty}, 0)`,
        updatedBy: ctx.userId,
      })
      .where(eq(schema.orderLines.id, lineId));
    await logLineAllocation(tx, ctx, order, lineId, prev, Math.max(prev - qty, 0));
  }
  await resolveShortages(tx, order.id);
  // Kit to Order: kit lines follow their components; unused component lines go away.
  await syncKitParents(tx, ctx, order.id);
  await removeIdleKitChildren(tx, ctx, order.id);
  const stillHeld = (
    await tx
      .select({ id: schema.inventoryAllocations.id })
      .from(schema.inventoryAllocations)
      .where(
        and(
          eq(schema.inventoryAllocations.orderId, order.id),
          inArray(schema.inventoryAllocations.status, [...ACTIVE_ALLOCATION_STATUSES]),
        ),
      )
      .limit(1)
  )[0];
  if (!stillHeld && (order.status === 'Ready to Pick' || order.status === 'Shortage')) {
    await setOrderStatus(tx, ctx, order, 'Open');
  }
  return allocs.reduce((s, a) => s + a.qty, 0);
}

export async function deallocate(
  tx: Tx,
  ctx: DomainCtx,
  input: { orderIds: readonly string[] },
): Promise<BulkResult> {
  const succeeded: string[] = [];
  const failed: { id: string; code: string; message: string }[] = [];
  for (const id of [...new Set(input.orderIds)]) {
    try {
      await withWriteTx(tx, async (inner) => {
        const order = (
          await inner.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1)
        )[0];
        if (!order || order.deletedAt) throw new DomainError('NOT_FOUND', 'Shipment order not found');
        checkScope(ctx, order, 'Shipment order');
        if (order.jobId)
          throw new DomainError(
            'INVALID_STATE',
            `Order ${order.code} is in a job. Remove it from the job or cancel the job first.`,
          );
        if (order.status !== 'Ready to Pick' && order.status !== 'Shortage') {
          throw new DomainError(
            'INVALID_STATE',
            `Order ${order.code} is ${order.status}; only Ready to Pick or Shortage orders can be deallocated.`,
          );
        }
        await deallocateOrder(inner, ctx, order);
      });
      succeeded.push(id);
    } catch (error) {
      failed.push({ id, ...describeError(error) });
    }
  }
  return { succeeded, failed };
}

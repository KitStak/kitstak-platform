/**
 * Work orders on the Production tab (src/lib/work-orders.ts explains the roll up). Reads the
 * program's builds, rolls them up, and edits the work order facts that live on every build of a
 * work order: the outside number, the hold and the customer date.
 */
import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { COUNTED_OUTPUT } from '@kitstak/db/programs';
import { addDays, isPlannableDay } from '@kitstak/programs-engine/calendar';
import { db, type Executor } from '@/server/db';
import { builds } from '@/server/db/schema';
import { invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { IsoDate } from '@/lib/program-types';
import type { ActivityDTO } from '@/lib/types';
import {
  countWorkOrders,
  isHeldBuild,
  rollupWorkOrders,
  type BuildCategory,
  type WorkOrderBuild,
  type WorkOrderRow,
} from '@/lib/work-orders';
import { variantKitShortages, type KitShortage } from '@/server/integrations/wms-kits';
import { kitLots, kitTransfers, type KitLot, type KitTransfer } from '@/server/integrations/wms-production';
import type { DomainContext } from '../_shared';
import { listTaskActivity, logActivity } from '../activity';
import { calendarFor, lockSettings, todayInZone, versionConflict } from './_program';
import { requireProgram, type ProgramAccess } from './access';
import { cleanWorkOrderRef } from './builds';
import { lineForBuilds, loadLines, moveFuturePlan } from './lines';
import { canBuild } from '@/lib/production-schedule';
import { emitProgramChanged } from './events';
import { listRecordLinksFor } from './links';

const MAX_ACTIVITY = 60;
const PACE_DAYS = 14;
const PROJECTION_LIMIT_DAYS = 3660;

/** One build row as the Production tab reads it, with the variant's WMS link. */
export interface ProductionBuild extends WorkOrderBuild {
  readonly coreItemId: string | null;
  readonly wmsProductId: string | null;
  readonly closeReason: string | null;
  readonly version: number;
}

/** Every live build of a program (cancelled ones too; the roll up leaves them out). */
export async function loadProductionBuilds(
  executor: Executor,
  ctx: DomainContext,
  program: { readonly id: string; readonly key: string },
): Promise<ProductionBuild[]> {
  const result =
    await executor.execute(sql`select b.task_id::text as id, ${program.key}::text || '-' || t.number::text as key,
      t.title, b.work_order_ref as "workOrderRef", b.split_from_id::text as "splitFromId",
      b.variant_id::text as "variantId", v.name as "variantName",
      b.planned_qty::float8 as "plannedQty", b.prior_qty::float8 as "priorQty", b.built_qty::float8 as "builtQty",
      s.category, s.name as "statusName", b.held, b.hold_reason as "holdReason", b.closed_short as "closedShort",
      b.close_reason as "closeReason", b.build_date::text as "buildDate", b.customer_due_on::text as "customerDueOn",
      v.core_item_id::text as "coreItemId", v.wms_product_id as "wmsProductId", b.line_id::text as "lineId", b.version
    from pm.builds b
    join pm.tasks t on t.id = b.task_id and t.org_id = b.org_id and t.deleted_at is null
    join pm.statuses s on s.id = t.status_id
    left join pm.program_variants v on v.id = b.variant_id and v.org_id = b.org_id and v.deleted_at is null
    where b.org_id = ${ctx.orgId}::uuid and b.program_id = ${program.id}::uuid
    order by b.build_date, t.number`);
  return (result.rows as unknown as (Omit<ProductionBuild, 'category'> & { category: string })[]).map(
    (row) => ({
      ...row,
      category: row.category as BuildCategory,
    }),
  );
}

export interface WorkOrdersDTO {
  readonly key: string;
  readonly unit: string;
  readonly today: IsoDate;
  readonly canPlan: boolean;
  readonly rows: readonly WorkOrderRow[];
  readonly counts: ReturnType<typeof countWorkOrders>;
}

export async function listWorkOrders(ctx: DomainContext, key: string): Promise<WorkOrdersDTO> {
  const access = await requireProgram(ctx, key);
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  const rows = rollupWorkOrders(await loadProductionBuilds(db, ctx, access.program), today);
  return {
    key: access.program.key,
    unit: access.settings.unitPlural,
    today,
    canPlan: access.caps.canPlan,
    rows,
    counts: countWorkOrders(rows),
  };
}

export interface WorkOrderDetailDTO {
  readonly key: string;
  readonly unit: string;
  readonly today: IsoDate;
  readonly canPlan: boolean;
  readonly row: WorkOrderRow;
  readonly builds: readonly {
    readonly id: string;
    readonly key: string;
    readonly title: string;
    readonly buildDate: IsoDate;
    readonly plannedQty: number;
    readonly priorQty: number;
    readonly builtQty: number;
    readonly statusName: string;
    readonly category: BuildCategory;
    readonly held: boolean;
    readonly closedShort: boolean;
    readonly closeReason: string | null;
  }[];
  /** Logged production per day, newest first. */
  readonly history: readonly { readonly day: IsoDate; readonly qty: number; readonly scrap: number }[];
  /** At the pace of the last two weeks, or null when there is no pace or nothing is left. */
  readonly projected: IsoDate | null;
  readonly materials:
    | { readonly state: 'ready' | 'short'; readonly components: readonly KitShortage[] }
    | { readonly state: 'unknown' };
  readonly lots: readonly KitLot[] | null;
  readonly transfers: readonly KitTransfer[] | null;
  readonly linkedOrders: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string | null;
    readonly url: string | null;
  }[];
  readonly exceptions: readonly string[];
  /** An open build has the hold flag set, which the editor can clear. */
  readonly heldFlag: boolean;
  /** An open build is held by its status name, which only a status change releases. */
  readonly statusHold: boolean;
  /** The line the open builds run on, when they share one. */
  readonly line: { readonly id: string; readonly name: string } | null;
  /** Open builds run on more than one line. */
  readonly mixedLines: boolean;
  /** The program's active lines, and whether each can build this work order's variants. */
  readonly lines: readonly { readonly id: string; readonly name: string; readonly canBuild: boolean }[];
  readonly activity: readonly ActivityDTO[];
}

const isOpenBuild = (b: { readonly category: BuildCategory }) =>
  b.category === 'todo' || b.category === 'in_progress';

async function findWorkOrder(
  ctx: DomainContext,
  access: ProgramAccess,
  id: string,
  today: IsoDate,
  executor: Executor = db,
): Promise<{ row: WorkOrderRow; list: ProductionBuild[] }> {
  const all = await loadProductionBuilds(executor, ctx, access.program);
  const row = rollupWorkOrders(all, today).find((r) => r.id === id);
  if (!row) throw notFound('That work order');
  const ids = new Set(row.buildIds);
  return { row, list: all.filter((b) => ids.has(b.id)) };
}

function projectFinish(
  calendar: Parameters<typeof isPlannableDay>[0],
  today: IsoDate,
  remaining: number,
  history: readonly { day: IsoDate; qty: number }[],
): IsoDate | null {
  if (remaining <= 0) return null;
  const since = addDays(today, -(PACE_DAYS - 1));
  const recent = history.filter((h) => h.day >= since && h.day <= today);
  const total = recent.reduce((sum, h) => sum + h.qty, 0);
  if (total <= 0) return null;
  let workDays = 0;
  for (let i = 0; i < PACE_DAYS; i++) {
    const day = addDays(since, i);
    if (isPlannableDay(calendar, day) || recent.some((h) => h.day === day)) workDays++;
  }
  let left = Math.ceil((remaining * Math.max(workDays, 1)) / total);
  const future = { ...calendar, activeTo: null };
  for (let i = 1; i <= PROJECTION_LIMIT_DAYS; i++) {
    const day = addDays(today, i);
    if (isPlannableDay(future, day) && --left <= 0) return day;
  }
  return null;
}

/** The variants on a work order, each with its kit link and what is left to build of it. */
function orderVariants(list: readonly ProductionBuild[]) {
  const byVariant = new Map<
    string,
    { link: { coreItemId: string | null; wmsProductId: string | null }; remaining: number }
  >();
  for (const b of list) {
    if (!b.variantId) continue;
    const open = b.category === 'todo' || b.category === 'in_progress';
    const left = open ? Math.max(b.plannedQty - b.priorQty - b.builtQty, 0) : 0;
    const current = byVariant.get(b.variantId);
    byVariant.set(b.variantId, {
      link: current?.link ?? { coreItemId: b.coreItemId, wmsProductId: b.wmsProductId },
      remaining: (current?.remaining ?? 0) + left,
    });
  }
  return [...byVariant.values()];
}

export async function getWorkOrder(ctx: DomainContext, key: string, id: string): Promise<WorkOrderDetailDTO> {
  const access = await requireProgram(ctx, key);
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  const { row, list } = await findWorkOrder(ctx, access, id, today);
  const buildIds = list.map((b) => b.id);
  const ids = sql.join(
    buildIds.map((b) => sql`${b}::uuid`),
    sql`, `,
  );
  const output =
    await db.execute(sql`select o.work_date::text as day, sum(o.qty)::float8 as qty, sum(o.scrap_qty)::float8 as scrap
    from pm.build_output o
    where o.org_id = ${ctx.orgId}::uuid and o.build_id in (${ids}) and o.deleted_at is null and ${COUNTED_OUTPUT}
    group by o.work_date order by o.work_date desc`);
  const history = output.rows as unknown as { day: IsoDate; qty: number; scrap: number }[];
  const variants = orderVariants(list);
  const pending = variants.filter((v) => v.remaining > 0);
  const [materialParts, lotParts, links, activityPages, lineRows] = await Promise.all([
    Promise.all(
      pending.map((v) => variantKitShortages(ctx, v.link, v.remaining.toFixed(3)).catch(() => null)),
    ),
    Promise.all(variants.map((v) => kitLots(ctx, v.link).catch(() => null))),
    Promise.all(list.map((b) => listRecordLinksFor(ctx, { type: 'pm_build', id: b.id }).catch(() => []))),
    Promise.all(list.map((b) => listTaskActivity(ctx, b.id, { limit: MAX_ACTIVITY }).catch(() => null))),
    loadLines(db, ctx, access.program.id),
  ]);
  const openLineIds = new Set(list.filter(isOpenBuild).map((b) => b.lineId ?? null));
  const currentLineId = openLineIds.size === 1 ? [...openLineIds][0]! : null;
  const currentLine = lineRows.find((l) => l.id === currentLineId) ?? null;
  const linkedOrders = links
    .flat()
    .filter((link) => link.type === 'wms_work_order' && !link.dangling)
    .filter((link, index, all) => all.findIndex((other) => other.id === link.id) === index)
    .map((link) => ({ id: link.id, title: link.title, status: link.status, url: link.url }));
  const wmsWorkOrderIds = linkedOrders.map((o) => o.id);
  const transferParts = await Promise.all(
    (variants.length ? variants.map((v) => v.link) : [null]).map((variant) =>
      kitTransfers(ctx, { variant, wmsWorkOrderIds }).catch(() => null),
    ),
  );
  // Every variant on the order counts: its own kit, its own share of what is left, its own lots.
  const materials =
    pending.length > 0 && materialParts.every((part) => part?.available)
      ? {
          available: true as const,
          components: materialParts.flatMap((part) => (part?.available ? part.components : [])),
        }
      : null;
  const lots = lotParts.every((part) => part === null) ? null : lotParts.flatMap((part) => part ?? []);
  const transfers = transferParts.every((part) => part === null)
    ? null
    : Array.from(new Map(transferParts.flatMap((part) => part ?? []).map((t) => [t.id, t])).values()).sort(
        (a, b) => b.at.localeCompare(a.at),
      );
  const shortages =
    materials && materials.available ? materials.components.filter((c) => Number(c.short) > 0) : [];
  const exceptions: string[] = [];
  if (row.status === 'hold') exceptions.push(row.holdReason ? `On hold: ${row.holdReason}` : 'On hold');
  if (row.late) exceptions.push(`Past the ${row.hasCustomerDate ? 'customer date' : 'build date'}`);
  for (const b of list)
    if (b.closedShort)
      exceptions.push(b.closeReason ? `${b.key} closed short: ${b.closeReason}` : `${b.key} closed short`);
  if (shortages.length)
    exceptions.push(
      `${shortages.length} ${shortages.length === 1 ? 'component is' : 'components are'} short`,
    );
  const activity = activityPages
    .flatMap((page) => page?.items ?? [])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_ACTIVITY);
  return {
    key: access.program.key,
    unit: access.settings.unitPlural,
    today,
    canPlan: access.caps.canPlan,
    row,
    builds: list.map((b) => ({
      id: b.id,
      key: b.key,
      title: b.title,
      buildDate: b.buildDate,
      plannedQty: b.plannedQty,
      priorQty: b.priorQty,
      builtQty: b.builtQty,
      statusName: b.statusName,
      category: b.category,
      held: b.held,
      closedShort: b.closedShort,
      closeReason: b.closeReason,
    })),
    history,
    projected: row.status === 'hold' ? null : projectFinish(calendar, today, row.remaining, history),
    materials:
      materials && materials.available && materials.components.length
        ? { state: shortages.length ? 'short' : 'ready', components: materials.components }
        : { state: 'unknown' },
    lots,
    transfers,
    linkedOrders,
    exceptions,
    heldFlag: list.some((b) => isOpenBuild(b) && b.held),
    statusHold: list.some((b) => isOpenBuild(b) && !b.held && isHeldBuild(b)),
    line: currentLine ? { id: currentLine.id, name: currentLine.name } : null,
    mixedLines: openLineIds.size > 1,
    lines: lineRows
      .filter((l) => l.status === 'active')
      .map((l) => ({
        id: l.id,
        name: l.name,
        canBuild: list.filter(isOpenBuild).every((b) => canBuild(l, b.variantId)),
      })),
    activity,
  };
}

export interface WorkOrderPatch {
  readonly workOrderRef?: string | null;
  readonly held?: boolean;
  readonly holdReason?: string | null;
  readonly customerDueOn?: IsoDate | null;
  /** The production line for the open builds. Null clears it. */
  readonly lineId?: string | null;
}

/**
 * Changes the facts every build of a work order shares. A hold applies to open builds only. Giving
 * a work order the number of another one joins the two. Returns the work order's id after the save.
 */
export async function updateWorkOrder(
  ctx: DomainContext,
  key: string,
  id: string,
  patch: WorkOrderPatch,
  expectedBuildIds?: readonly string[],
): Promise<{ id: string }> {
  const access = await requireProgram(ctx, key, 'build:plan');
  if (patch.customerDueOn && !isIsoDate(patch.customerDueOn))
    throw invalid('Pick a valid customer date.', { customerDueOn: 'Pick a valid date.' });
  const ref = patch.workOrderRef === undefined ? undefined : cleanWorkOrderRef(patch.workOrderRef);
  const reason = patch.holdReason?.trim().slice(0, 500) || null;
  const calendar = await calendarFor(db, ctx, access.program, access.settings);
  const today = todayInZone(calendar.timezone);
  let nextId = id;
  await db.transaction(async (tx) => {
    await lockSettings(tx, [access.program.id], 'update');
    const { row, list } = await findWorkOrder(ctx, access, id, today, tx);
    if (expectedBuildIds && [...expectedBuildIds].sort().join() !== [...row.buildIds].sort().join())
      throw versionConflict();
    await tx
      .select({ id: builds.taskId })
      .from(builds)
      .where(and(eq(builds.orgId, ctx.orgId), inArray(builds.taskId, [...row.buildIds])))
      .for('update');
    const openList = list.filter(isOpenBuild);
    const line =
      patch.lineId === undefined
        ? undefined
        : await lineForBuilds(tx, ctx, access.program.id, patch.lineId, openList);
    for (const build of list) {
      const set: Partial<typeof builds.$inferInsert> = {};
      const entries: { field: string; before: unknown; after: unknown }[] = [];
      if (ref !== undefined && ref !== build.workOrderRef) {
        set.workOrderRef = ref;
        entries.push({ field: 'work_order_ref', before: build.workOrderRef, after: ref });
      }
      const open = build.category === 'todo' || build.category === 'in_progress';
      if (
        patch.held !== undefined &&
        open &&
        (patch.held !== build.held || (patch.held && reason !== build.holdReason))
      ) {
        set.held = patch.held;
        set.holdReason = patch.held ? reason : null;
        entries.push({
          field: 'held',
          before: { held: build.held, reason: build.holdReason },
          after: { held: patch.held, reason: patch.held ? reason : null },
        });
      }
      if (line !== undefined && open && (line?.id ?? null) !== (build.lineId ?? null)) {
        set.lineId = line?.id ?? null;
        entries.push({
          field: 'line',
          before: { id: build.lineId ?? null },
          after: { id: line?.id ?? null, name: line?.name ?? null },
        });
      }
      if (patch.customerDueOn !== undefined && patch.customerDueOn !== build.customerDueOn) {
        set.customerDueOn = patch.customerDueOn;
        entries.push({ field: 'customer_due_on', before: build.customerDueOn, after: patch.customerDueOn });
      }
      if (entries.length === 0) continue;
      await tx
        .update(builds)
        .set({ ...set, version: sql`${builds.version} + 1`, updatedAt: new Date() })
        .where(and(eq(builds.taskId, build.id), eq(builds.orgId, ctx.orgId)));
      if (set.lineId !== undefined) await moveFuturePlan(tx, ctx, [build.id], set.lineId, today);
      for (const entry of entries)
        await logActivity(tx, ctx, {
          verb: 'build.updated',
          entityType: 'task',
          entityId: build.id,
          projectId: access.program.id,
          taskId: build.id,
          field: entry.field,
          before: entry.before,
          after: entry.after,
        });
    }
    await emitProgramChanged(tx, ctx, access.program.id);
    if (ref !== undefined) {
      // Find the work order the first build belongs to now: clearing a number can split a group.
      const after = rollupWorkOrders(await loadProductionBuilds(tx, ctx, access.program), today);
      nextId = after.find((r) => r.buildIds.includes(row.primaryId))?.id ?? id;
    }
  });
  return { id: nextId };
}

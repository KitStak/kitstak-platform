/**
 * Work orders on the Production tab. A work order is one or more builds that share a work order
 * number (`pm.builds.work_order_ref`). A build without a number is its own work order, together
 * with the builds split from it. A split lowers the original's planned qty to what it built, so
 * adding the builds of one work order counts every unit once.
 */
import type { IsoDate } from './program-types';

/** Status names that mean a build is on hold (custom statuses), besides the hold flag. */
export const HOLD_STATUS_NAMES: readonly string[] = ['on hold', 'hold', 'paused'];

export type BuildCategory = 'todo' | 'in_progress' | 'done' | 'cancelled';

export interface WorkOrderBuild {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly workOrderRef: string | null;
  readonly splitFromId: string | null;
  readonly variantId: string | null;
  readonly variantName: string | null;
  readonly plannedQty: number;
  readonly priorQty: number;
  readonly builtQty: number;
  readonly category: BuildCategory;
  readonly statusName: string;
  readonly held: boolean;
  readonly holdReason: string | null;
  readonly closedShort: boolean;
  readonly buildDate: IsoDate;
  readonly customerDueOn: IsoDate | null;
  readonly lineId?: string | null;
}

export type WorkOrderStatus = 'planned' | 'building' | 'hold' | 'done' | 'short';
/** How the progress reads: risk (on hold or late), behind, good, or not started. */
export type WorkOrderTone = 'risk' | 'behind' | 'good' | 'idle';

export const WORK_ORDER_STATUS_LABELS: Readonly<Record<WorkOrderStatus, string>> = {
  planned: 'Planned',
  building: 'Building',
  hold: 'Hold',
  done: 'Done',
  short: 'Closed short',
};

export interface WorkOrderRow {
  /** Stable id: `ref:<number>` or `build:<first build id>`. */
  readonly id: string;
  /** What people see: the work order number, else the first build's key. */
  readonly number: string;
  readonly ref: string | null;
  readonly title: string;
  readonly variantId: string | null;
  readonly variantName: string | null;
  readonly buildIds: readonly string[];
  /** The first build (oldest date), used to open the build page. */
  readonly primaryId: string;
  readonly primaryKey: string;
  readonly ordered: number;
  readonly prior: number;
  /** Logged in KitStak (build output). */
  readonly newQty: number;
  readonly completed: number;
  readonly remaining: number;
  readonly percent: number;
  readonly status: WorkOrderStatus;
  readonly holdReason: string | null;
  readonly startDate: IsoDate;
  readonly endDate: IsoDate;
  /** The customer date when set, else the last build date. */
  readonly dueDate: IsoDate;
  readonly hasCustomerDate: boolean;
  readonly late: boolean;
  readonly tone: WorkOrderTone;
  readonly lineIds: readonly string[];
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export function isHeldBuild(build: Pick<WorkOrderBuild, 'held' | 'statusName' | 'category'>): boolean {
  if (build.category === 'done' || build.category === 'cancelled') return false;
  return build.held || HOLD_STATUS_NAMES.includes(build.statusName.trim().toLowerCase());
}

/** The id a work order is grouped by. */
export function workOrderId(ref: string | null, rootBuildId: string): string {
  return ref ? `ref:${ref.trim().toLowerCase()}` : `build:${rootBuildId}`;
}

const refKey = (ref: string | null) => ref?.trim().toLowerCase() || null;
const sameRef = (a: string | null, b: string | null) => refKey(a) === refKey(b);

function rootOf(build: WorkOrderBuild, byId: ReadonlyMap<string, WorkOrderBuild>): string {
  let current = build;
  const seen = new Set<string>([current.id]);
  while (current.splitFromId) {
    const parent = byId.get(current.splitFromId);
    // A parent with a work order number of its own belongs to that work order, not this one.
    if (!parent || seen.has(parent.id) || sameRef(parent.workOrderRef, build.workOrderRef) === false) break;
    seen.add(parent.id);
    current = parent;
  }
  return current.id;
}

function statusOf(builds: readonly WorkOrderBuild[], completed: number, ordered: number): WorkOrderStatus {
  const open = builds.filter((b) => b.category === 'todo' || b.category === 'in_progress');
  if (open.some(isHeldBuild)) return 'hold';
  if (open.length === 0) return builds.some((b) => b.closedShort) || completed < ordered ? 'short' : 'done';
  if (open.some((b) => b.category === 'in_progress') || completed > 0) return 'building';
  return 'planned';
}

function toneOf(status: WorkOrderStatus, late: boolean, percent: number, completed: number): WorkOrderTone {
  if (status === 'hold' || late) return 'risk';
  if (status === 'done') return 'good';
  if (completed === 0) return 'idle';
  return percent >= 50 ? 'good' : 'behind';
}

/** Rolls builds up to work orders. Cancelled builds are left out. Open orders first, by start date. */
export function rollupWorkOrders(builds: readonly WorkOrderBuild[], today: IsoDate): WorkOrderRow[] {
  const live = builds.filter((b) => b.category !== 'cancelled');
  const byId = new Map(live.map((b) => [b.id, b]));
  const groups = new Map<string, WorkOrderBuild[]>();
  for (const build of live) {
    const id = workOrderId(build.workOrderRef, rootOf(build, byId));
    groups.set(id, [...(groups.get(id) ?? []), build]);
  }
  const rows = Array.from(groups, ([id, list]): WorkOrderRow => {
    const sorted = [...list].sort(
      (a, b) => a.buildDate.localeCompare(b.buildDate) || a.key.localeCompare(b.key),
    );
    const first = sorted[0]!;
    let ordered = 0;
    let prior = 0;
    let newQty = 0;
    let completed = 0;
    let remaining = 0;
    for (const b of sorted) {
      const done = b.priorQty + b.builtQty;
      ordered += b.plannedQty;
      prior += b.priorQty;
      newQty += b.builtQty;
      completed += Math.min(done, b.plannedQty);
      if (b.category === 'todo' || b.category === 'in_progress')
        remaining += Math.max(b.plannedQty - done, 0);
    }
    const status = statusOf(sorted, round(completed), round(ordered));
    const customer =
      sorted
        .map((b) => b.customerDueOn)
        .filter((d): d is IsoDate => Boolean(d))
        .sort()[0] ?? null;
    const endDate = sorted.at(-1)!.buildDate;
    const dueDate = customer ?? endDate;
    const percent = ordered > 0 ? Math.round((1000 * completed) / ordered) / 10 : 0;
    const late = status !== 'done' && status !== 'short' && dueDate < today;
    return {
      id,
      number: first.workOrderRef ?? first.key,
      ref: first.workOrderRef,
      title: first.title,
      variantId: first.variantId,
      variantName: first.variantName,
      buildIds: sorted.map((b) => b.id),
      primaryId: first.id,
      primaryKey: first.key,
      ordered: round(ordered),
      prior: round(prior),
      newQty: round(newQty),
      completed: round(completed),
      remaining: round(remaining),
      percent,
      status,
      holdReason: sorted.find((b) => isHeldBuild(b) && b.holdReason)?.holdReason ?? null,
      startDate: first.buildDate,
      endDate,
      dueDate,
      hasCustomerDate: customer !== null,
      late,
      tone: toneOf(status, late, percent, completed),
      lineIds: Array.from(new Set(sorted.map((b) => b.lineId).filter((l): l is string => Boolean(l)))),
    };
  });
  const closed = (row: WorkOrderRow) => (row.status === 'done' || row.status === 'short' ? 1 : 0);
  return rows.sort(
    (a, b) =>
      closed(a) - closed(b) || a.startDate.localeCompare(b.startDate) || a.number.localeCompare(b.number),
  );
}

export interface WorkOrderCounts {
  readonly open: number;
  readonly completed: number;
  readonly held: number;
  readonly late: number;
}

export function countWorkOrders(rows: readonly WorkOrderRow[]): WorkOrderCounts {
  return {
    open: rows.filter((r) => r.status === 'planned' || r.status === 'building' || r.status === 'hold').length,
    completed: rows.filter((r) => r.status === 'done' || r.status === 'short').length,
    held: rows.filter((r) => r.status === 'hold').length,
    late: rows.filter((r) => r.late).length,
  };
}

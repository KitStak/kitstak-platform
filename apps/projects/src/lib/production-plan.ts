/**
 * The Production schedule as its page reads it, and the pure helpers its three views share
 * (calendar, timeline and table). Edits live in a draft: a new plan from today on for some builds.
 * Saving sends each edited build's whole plan from today on as one revision.
 */
import { addDays, eachDay, weekday } from '@kitstak/programs-engine/calendar';
import type { ProgramCalendar } from '@kitstak/programs-engine';
import type { IsoDate } from './program-types';
import {
  capacityWarnings,
  isLineDay,
  lineDayCapacity,
  materialLimit,
  mergePlanDays,
  type CapacityWarning,
  type LineConfig,
  type LineLoad,
  type PlanDay,
} from './production-schedule';

export type PlanSourceName = 'auto' | 'manual' | 'carry' | 'split' | 'move';
export type ScheduleView = 'calendar' | 'timeline' | 'table';
export const SCHEDULE_VIEWS: readonly { readonly id: ScheduleView; readonly label: string }[] = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'table', label: 'Table' },
];

export interface PlanBuildDTO {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly workOrderRef: string | null;
  readonly variantId: string | null;
  readonly variantName: string | null;
  readonly lineId: string | null;
  readonly plannedQty: number;
  readonly priorQty: number;
  readonly builtQty: number;
  /** Left to build from today: the build less earlier work and output before today. */
  readonly open: number;
  readonly buildDate: IsoDate;
  readonly dueOn: IsoDate | null;
  readonly held: boolean;
  readonly finished: boolean;
  readonly splitFromId: string | null;
}

export interface PlanCell {
  readonly buildId: string;
  readonly day: IsoDate;
  readonly qty: number;
}

export interface PlanRowDTO extends PlanCell {
  readonly source: PlanSourceName;
  readonly lineId: string | null;
}

export interface ProductionPlanDTO {
  readonly key: string;
  readonly unit: string;
  readonly today: IsoDate;
  readonly canPlan: boolean;
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly calendar: ProgramCalendar;
  readonly holidays: readonly { readonly date: IsoDate; readonly name: string }[];
  readonly lines: readonly LineConfig[];
  /** Retired lines that shown builds still name, so their history keeps its group. */
  readonly retiredLines: readonly { readonly id: string; readonly name: string }[];
  readonly builds: readonly PlanBuildDTO[];
  /** The current plan: rows in the range, and every row from today on. */
  readonly plan: readonly PlanRowDTO[];
  /** Each build's first plan, in the range. */
  readonly original: readonly PlanCell[];
  /** Counted output, in the range. */
  readonly actual: readonly PlanCell[];
  /** Units the parts on hand can build, per variant. Null when the warehouse cannot tell. */
  readonly materials: readonly {
    readonly variantId: string;
    readonly name: string;
    readonly buildable: number | null;
  }[];
  readonly revision: { readonly number: number; readonly at: string; readonly note: string | null } | null;
}

/** A new plan from today on, per edited build. */
export type PlanDraft = ReadonlyMap<string, readonly PlanDay[]>;

const SCALE = 1000;
const units = (qty: number) => Math.round(qty * SCALE);
const fromUnits = (value: number) => value / SCALE;

/** The days a view shows around `anchor`: a whole month grid, four weeks, or two weeks. */
export function viewRange(view: ScheduleView, anchor: IsoDate): { from: IsoDate; to: IsoDate } {
  if (view === 'calendar') {
    const first = `${anchor.slice(0, 7)}-01` as IsoDate;
    const from = addDays(first, -weekday(first));
    const last = addDays(`${shiftMonthStart(first, 1)}` as IsoDate, -1);
    return { from, to: addDays(last, 6 - weekday(last)) };
  }
  return { from: anchor, to: addDays(anchor, view === 'timeline' ? 27 : 13) };
}

/** How far the arrows move in a view. */
export function stepAnchor(view: ScheduleView, anchor: IsoDate, direction: 1 | -1): IsoDate {
  if (view === 'calendar') return shiftMonthStart(`${anchor.slice(0, 7)}-01` as IsoDate, direction);
  return addDays(anchor, direction * (view === 'timeline' ? 28 : 14));
}

function shiftMonthStart(first: IsoDate, months: number): IsoDate {
  const [y, m] = first.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, '0')}-01` as IsoDate;
}

export function rangeDays(from: IsoDate, to: IsoDate): IsoDate[] {
  return eachDay(from, to);
}

/** The current plan per build, with draft builds' days from today on replaced. */
export function plansFor(dto: ProductionPlanDTO, draft: PlanDraft): Map<string, PlanDay[]> {
  const out = new Map<string, PlanDay[]>();
  for (const row of dto.plan) {
    if (draft.has(row.buildId) && row.day >= dto.today) continue;
    const list = out.get(row.buildId) ?? [];
    list.push({ day: row.day, qty: row.qty });
    out.set(row.buildId, list);
  }
  for (const [buildId, days] of draft) {
    out.set(buildId, mergePlanDays(out.get(buildId) ?? [], days));
  }
  for (const [id, list] of out) out.set(id, mergePlanDays(list));
  return out;
}

/** A build's saved plan from today on. */
export function savedFuture(dto: ProductionPlanDTO, buildId: string): PlanDay[] {
  return mergePlanDays(
    dto.plan
      .filter((r) => r.buildId === buildId && r.day >= dto.today)
      .map((r) => ({ day: r.day, qty: r.qty })),
  );
}

/** What a build has planned from today on. */
export function futureSum(plan: readonly PlanDay[] | undefined, today: IsoDate): number {
  return fromUnits((plan ?? []).reduce((sum, d) => (d.day >= today ? sum + units(d.qty) : sum), 0));
}

/** Left to plan: what is open less what is planned from today on. Negative when over. */
export function unplanned(build: PlanBuildDTO, plan: readonly PlanDay[] | undefined, today: IsoDate): number {
  return fromUnits(units(build.open) - units(futureSum(plan, today)));
}

/** Units on a day for a build. */
export function qtyOn(plan: readonly PlanDay[] | undefined, day: IsoDate): number {
  return plan?.find((d) => d.day === day)?.qty ?? 0;
}

/** True when the build's line (or the program, with no line) runs on the day. */
export function isOpenDay(dto: ProductionPlanDTO, lineId: string | null, day: IsoDate): boolean {
  const line = lineId ? dto.lines.find((l) => l.id === lineId) : undefined;
  return isLineDay(line ?? PROGRAM_LINE, dto.calendar, day);
}

const PROGRAM_LINE: LineConfig = {
  id: '',
  name: '',
  workingDays: null,
  daysOff: [],
  downRanges: [],
  ratePerHour: null,
  hoursPerDay: 8,
  downtimeMinutes: 0,
  changeoverMinutes: 0,
  variantIds: [],
};

/** The holiday or line down reason for a closed day, if there is one. */
export function closedReason(dto: ProductionPlanDTO, lineId: string | null, day: IsoDate): string | null {
  const holiday = dto.holidays.find((h) => h.date === day);
  if (holiday) return holiday.name;
  const line = lineId ? dto.lines.find((l) => l.id === lineId) : undefined;
  const down = line?.downRanges.find((r) => day >= r.from && day <= r.to);
  if (down) return down.reason ? `Down · ${down.reason}` : 'Down';
  if (line?.daysOff.includes(day)) return 'Day off';
  return null;
}

/** Line loads from today on, for the capacity check. */
export function loadsFor(dto: ProductionPlanDTO, plans: ReadonlyMap<string, readonly PlanDay[]>): LineLoad[] {
  const loads: LineLoad[] = [];
  for (const build of dto.builds) {
    if (!build.lineId) continue;
    for (const d of plans.get(build.id) ?? [])
      if (d.day >= dto.today && d.qty > 0)
        loads.push({ lineId: build.lineId, day: d.day, qty: d.qty, variantId: build.variantId });
  }
  return loads;
}

export function warningsFor(
  dto: ProductionPlanDTO,
  plans: ReadonlyMap<string, readonly PlanDay[]>,
): CapacityWarning[] {
  return capacityWarnings(dto.lines, dto.calendar, loadsFor(dto, plans));
}

/** Planned and capacity of a line on a day, counting changeovers. Capacity null when unknown. */
export function lineDay(
  dto: ProductionPlanDTO,
  plans: ReadonlyMap<string, readonly PlanDay[]>,
  lineId: string,
  day: IsoDate,
): { planned: number; capacity: number | null; open: boolean } {
  const line = dto.lines.find((l) => l.id === lineId);
  if (!line) return { planned: 0, capacity: null, open: false };
  let total = 0;
  const variants = new Set<string>();
  for (const build of dto.builds) {
    if (build.lineId !== lineId) continue;
    const qty = qtyOn(plans.get(build.id), day);
    if (qty <= 0) continue;
    total += units(qty);
    if (build.variantId) variants.add(build.variantId);
  }
  const open = isLineDay(line, dto.calendar, day);
  return {
    planned: fromUnits(total),
    capacity: open ? lineDayCapacity(line, Math.max(0, variants.size - 1)) : 0,
    open,
  };
}

/** The first day each variant's plan needs more parts than are on hand. */
export function materialShortDays(
  dto: ProductionPlanDTO,
  plans: ReadonlyMap<string, readonly PlanDay[]>,
): Map<string, IsoDate> {
  const out = new Map<string, IsoDate>();
  for (const material of dto.materials) {
    if (material.buildable === null) continue;
    const merged = mergePlanDays(
      ...dto.builds
        .filter((b) => b.variantId === material.variantId && !b.finished)
        .map((b) => (plans.get(b.id) ?? []).filter((d) => d.day >= dto.today)),
    );
    const limit = materialLimit(merged, material.buildable);
    if (limit.firstShortDay) out.set(material.variantId, limit.firstShortDay);
  }
  return out;
}

/** Sets a build's units on one day in the draft. */
export function withDay(
  dto: ProductionPlanDTO,
  draft: PlanDraft,
  buildId: string,
  day: IsoDate,
  qty: number,
): PlanDraft {
  const base = draft.get(buildId) ?? savedFuture(dto, buildId);
  const next = base.filter((d) => d.day !== day);
  if (qty > 0) next.push({ day, qty: fromUnits(units(qty)) });
  return withBuild(dto, draft, buildId, mergePlanDays(next));
}

/** Moves some or all of a build's units from one day to another in the draft. */
export function withMove(
  dto: ProductionPlanDTO,
  draft: PlanDraft,
  buildId: string,
  from: IsoDate,
  to: IsoDate,
  qty?: number,
): PlanDraft {
  if (from === to) return draft;
  const base = draft.get(buildId) ?? savedFuture(dto, buildId);
  const have = units(qtyOn(base, from));
  const moved = Math.min(have, qty === undefined ? have : units(qty));
  if (moved <= 0) return draft;
  const next = base
    .map((d) => (d.day === from ? { day: d.day, qty: fromUnits(have - moved) } : d))
    .filter((d) => d.qty > 0);
  next.push({ day: to, qty: fromUnits(moved) });
  return withBuild(dto, draft, buildId, mergePlanDays(next));
}

/** Splits a day's units evenly over it and the next open days of the build's line. */
export function withSplit(
  dto: ProductionPlanDTO,
  draft: PlanDraft,
  buildId: string,
  day: IsoDate,
  parts: number,
): PlanDraft {
  const build = dto.builds.find((b) => b.id === buildId);
  const base = draft.get(buildId) ?? savedFuture(dto, buildId);
  const total = units(qtyOn(base, day));
  if (!build || total <= 0 || parts < 2) return draft;
  const days: IsoDate[] = [day];
  for (let d = addDays(day, 1), guard = 0; days.length < parts && guard < 366; d = addDays(d, 1), guard++)
    if (isOpenDay(dto, build.lineId, d)) days.push(d);
  const share = Math.floor(total / days.length);
  const extra = total - share * days.length;
  const next = base.filter((d) => d.day !== day);
  days.forEach((d, i) => next.push({ day: d, qty: fromUnits(share + (i < extra ? 1 : 0)) }));
  return withBuild(dto, draft, buildId, mergePlanDays(next));
}

/**
 * Shifts a build's plan from today on by some days. Days that would land before today stay put.
 */
export function withShift(
  dto: ProductionPlanDTO,
  draft: PlanDraft,
  buildId: string,
  days: number,
): PlanDraft {
  if (days === 0) return draft;
  const base = draft.get(buildId) ?? savedFuture(dto, buildId);
  const next = base.map((d) => {
    const to = addDays(d.day, days);
    return { day: to >= dto.today ? to : d.day, qty: d.qty };
  });
  return withBuild(dto, draft, buildId, mergePlanDays(next));
}

function withBuild(
  dto: ProductionPlanDTO,
  draft: PlanDraft,
  buildId: string,
  days: readonly PlanDay[],
): PlanDraft {
  const next = new Map(draft);
  if (samePlan(days, savedFuture(dto, buildId))) next.delete(buildId);
  else next.set(buildId, days);
  return next;
}

function samePlan(a: readonly PlanDay[], b: readonly PlanDay[]): boolean {
  const x = mergePlanDays(a).filter((d) => d.qty > 0);
  const y = mergePlanDays(b).filter((d) => d.qty > 0);
  return x.length === y.length && x.every((d, i) => d.day === y[i]!.day && units(d.qty) === units(y[i]!.qty));
}

/** The draft as a save: each edited build's days from today on. */
export function draftChanges(draft: PlanDraft): { buildId: string; days: PlanDay[] }[] {
  return Array.from(draft, ([buildId, days]) => ({
    buildId,
    days: days.filter((d) => d.qty > 0).map((d) => ({ day: d.day, qty: d.qty })),
  }));
}

/** Builds in the draft that plan more than is left to build. */
export function overPlanned(dto: ProductionPlanDTO, draft: PlanDraft): PlanBuildDTO[] {
  return dto.builds.filter((b) => draft.has(b.id) && unplanned(b, draft.get(b.id), dto.today) < 0);
}

/** Day totals across builds: original plan, current plan and output. */
export function dayTotals(
  dto: ProductionPlanDTO,
  plans: ReadonlyMap<string, readonly PlanDay[]>,
  day: IsoDate,
): { original: number; current: number; actual: number | null } {
  let original = 0;
  let current = 0;
  let actual = 0;
  for (const r of dto.original) if (r.day === day) original += units(r.qty);
  for (const list of plans.values()) current += units(qtyOn(list, day));
  for (const r of dto.actual) if (r.day === day) actual += units(r.qty);
  return {
    original: fromUnits(original),
    current: fromUnits(current),
    actual: day > dto.today ? null : fromUnits(actual),
  };
}

/** A build's original plan on a day. */
export function originalOn(dto: ProductionPlanDTO, buildId: string, day: IsoDate): number {
  return fromUnits(
    dto.original.filter((r) => r.buildId === buildId && r.day === day).reduce((s, r) => s + units(r.qty), 0),
  );
}

/** A build's output on a day. */
export function actualOn(dto: ProductionPlanDTO, buildId: string, day: IsoDate): number {
  return fromUnits(
    dto.actual.filter((r) => r.buildId === buildId && r.day === day).reduce((s, r) => s + units(r.qty), 0),
  );
}

/** Builds that show in the views: open ones, and closed ones with plan or output in the range. */
export function shownBuilds(dto: ProductionPlanDTO, plans: ReadonlyMap<string, readonly PlanDay[]>) {
  const inRange = (id: string) =>
    (plans.get(id) ?? []).some((d) => d.day >= dto.from && d.day <= dto.to) ||
    dto.actual.some((r) => r.buildId === id);
  return dto.builds.filter((b) => !b.finished || inRange(b.id));
}

/** First and last planned day of a build, or null with no plan. */
export function planSpan(plan: readonly PlanDay[] | undefined): { first: IsoDate; last: IsoDate } | null {
  const days = (plan ?? []).filter((d) => d.qty > 0).map((d) => d.day);
  if (days.length === 0) return null;
  days.sort();
  return { first: days[0]!, last: days[days.length - 1]! };
}

export const qtyText = (qty: number) => qty.toLocaleString('en-US', { maximumFractionDigits: 1 });

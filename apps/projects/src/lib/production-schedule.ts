/**
 * The scheduling engine for production lines (pure, no database). It answers:
 * - which days a line can run (program calendar, line work days, holidays, days off, down days),
 * - how many units a line can make on a day (rate, hours, downtime, changeovers),
 * - how to spread a quantity across days (fill each day to capacity, or even),
 * - how to carry an unfinished quantity forward onto the next open days,
 * - which days are over capacity and from which day materials run out,
 * - how the original plan compares with the latest one.
 *
 * Quantities are worked in thousandths (integers) so splits never drift, and returned as numbers
 * with three decimals.
 */
import { addDays, eachDay, isActiveDay, isPausedOn, weekday } from '@kitstak/programs-engine/calendar';
import type { ProgramCalendar } from '@kitstak/programs-engine';
import type { IsoDate } from './program-types';

/** A production line as the engine needs it. */
export interface LineConfig {
  readonly id: string;
  readonly name: string;
  /** Null uses the program work days. */
  readonly workingDays: readonly number[] | null;
  readonly daysOff: readonly IsoDate[];
  readonly downRanges: readonly {
    readonly from: IsoDate;
    readonly to: IsoDate;
    readonly reason?: string | null;
  }[];
  /** Units per hour. Null when the rate is not set, so capacity is unknown. */
  readonly ratePerHour: number | null;
  readonly hoursPerDay: number;
  readonly downtimeMinutes: number;
  readonly changeoverMinutes: number;
  /** Empty means every variant. */
  readonly variantIds: readonly string[];
}

export interface PlanDay {
  readonly day: IsoDate;
  readonly qty: number;
}

/** How far ahead the engine looks for open days. */
export const MAX_SCHEDULE_DAYS = 366;

const SCALE = 1000;
const toUnits = (qty: number) => Math.round(qty * SCALE);
const fromUnits = (units: number) => units / SCALE;

/** True when the line can run on the day: a program day, a line work day, not off, not down. */
export function isLineDay(line: LineConfig, calendar: ProgramCalendar, day: IsoDate): boolean {
  if (!isActiveDay(calendar, day) || isPausedOn(calendar, day)) return false;
  if (line.daysOff.includes(day)) return false;
  if (line.downRanges.some((range) => day >= range.from && day <= range.to)) return false;
  // Holidays and program days off apply to every line; extra program work days open every line.
  if (calendar.extraWorkDays.includes(day)) return true;
  if (calendar.daysOff.includes(day)) return false;
  return (line.workingDays ?? calendar.workingDays).includes(weekday(day));
}

/** The days the line can run from `from` to `to`, both included. */
export function lineDays(line: LineConfig, calendar: ProgramCalendar, from: IsoDate, to: IsoDate): IsoDate[] {
  return eachDay(from, to).filter((day) => isLineDay(line, calendar, day));
}

/** The next `count` open days of the line from `from` on, looking at most a year ahead. */
export function nextLineDays(
  line: LineConfig,
  calendar: ProgramCalendar,
  from: IsoDate,
  count: number,
): IsoDate[] {
  const days: IsoDate[] = [];
  for (let i = 0; i < MAX_SCHEDULE_DAYS && days.length < count; i++) {
    const day = addDays(from, i);
    if (isLineDay(line, calendar, day)) days.push(day);
  }
  return days;
}

/** True when the line can build the variant. A build with no variant fits any line. */
export function canBuild(line: Pick<LineConfig, 'variantIds'>, variantId: string | null): boolean {
  return line.variantIds.length === 0 || variantId === null || line.variantIds.includes(variantId);
}

/**
 * Units the line can make in a day after planned downtime and `changeovers` switches between
 * variants. Null when the rate is not set.
 */
export function lineDayCapacity(line: LineConfig, changeovers = 0): number | null {
  if (line.ratePerHour === null || line.ratePerHour <= 0) return null;
  const minutes =
    line.hoursPerDay * 60 - line.downtimeMinutes - Math.max(0, changeovers) * line.changeoverMinutes;
  return fromUnits(Math.floor(toUnits((Math.max(0, minutes) * line.ratePerHour) / 60)));
}

/** Splits a quantity into `parts` shares that add up exactly. The first shares take the remainder. */
export function evenShares(qty: number, parts: number): number[] {
  if (parts <= 0) return [];
  const total = toUnits(qty);
  const base = Math.floor(total / parts);
  const extra = total - base * parts;
  return Array.from({ length: parts }, (_, i) => fromUnits(base + (i < extra ? 1 : 0)));
}

export interface SpreadInput {
  readonly qty: number;
  /** The open days, in order. */
  readonly days: readonly IsoDate[];
  /** `fill` fills each day up to its free capacity; `even` splits the quantity evenly. */
  readonly mode: 'fill' | 'even';
  /** Units the line can make on a day, or null when unknown. */
  readonly capacity?: (day: IsoDate) => number | null;
  /** Units already planned on the line that day by other builds. */
  readonly load?: (day: IsoDate) => number;
}

export interface SpreadResult {
  readonly days: readonly PlanDay[];
  /** What did not fit in the days given. */
  readonly unplaced: number;
}

/**
 * Spreads a quantity across days. `fill` puts as much as fits on each day in order, so work ends as
 * early as possible; a day with unknown capacity takes all that is left. `even` ignores capacity and
 * gives each day the same share.
 */
export function spreadQuantity(input: SpreadInput): SpreadResult {
  const total = toUnits(input.qty);
  if (total <= 0 || input.days.length === 0) return { days: [], unplaced: fromUnits(Math.max(total, 0)) };
  const capacities = input.days.map((day) => input.capacity?.(day) ?? null);
  if (input.mode === 'even') {
    const shares = evenShares(fromUnits(total), input.days.length);
    return {
      days: input.days.map((day, i) => ({ day, qty: shares[i]! })).filter((d) => d.qty > 0),
      unplaced: 0,
    };
  }
  let left = total;
  const days: PlanDay[] = [];
  input.days.forEach((day, i) => {
    if (left <= 0) return;
    const capacity = capacities[i];
    const free =
      capacity === null || capacity === undefined
        ? left
        : Math.max(0, toUnits(capacity) - toUnits(input.load?.(day) ?? 0));
    const take = Math.min(free, left);
    if (take > 0) days.push({ day, qty: fromUnits(take) });
    left -= take;
  });
  return { days, unplaced: fromUnits(left) };
}

/** Merges plan days by day, adding quantities, and drops empty days. Sorted by day. */
export function mergePlanDays(...lists: readonly (readonly PlanDay[])[]): PlanDay[] {
  const byDay = new Map<IsoDate, number>();
  for (const list of lists) for (const d of list) byDay.set(d.day, (byDay.get(d.day) ?? 0) + toUnits(d.qty));
  return Array.from(byDay, ([day, units]) => ({ day, qty: fromUnits(units) }))
    .filter((d) => d.qty > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** Moves quantity from one day to another (drag and drop). The rest of the plan stays. */
export function moveQuantity(plan: readonly PlanDay[], from: IsoDate, to: IsoDate, qty?: number): PlanDay[] {
  const source = plan.find((d) => d.day === from);
  if (!source || from === to) return mergePlanDays(plan);
  const moved = Math.min(toUnits(qty ?? source.qty), toUnits(source.qty));
  return mergePlanDays(
    plan.map((d) => (d.day === from ? { day: d.day, qty: fromUnits(toUnits(d.qty) - moved) } : d)),
    [{ day: to, qty: fromUnits(moved) }],
  );
}

/** Sets one day's quantity (a manual override). Zero removes the day. */
export function setDayQuantity(plan: readonly PlanDay[], day: IsoDate, qty: number): PlanDay[] {
  return mergePlanDays(
    plan.filter((d) => d.day !== day),
    qty > 0 ? [{ day, qty }] : [],
  );
}

export interface CarryInput {
  readonly plan: readonly PlanDay[];
  /** Logged output by day. */
  readonly actual: ReadonlyMap<IsoDate, number>;
  readonly today: IsoDate;
  /** Open days from today on, in order. */
  readonly futureDays: readonly IsoDate[];
  readonly capacity?: (day: IsoDate) => number | null;
  readonly load?: (day: IsoDate) => number;
  /**
   * The most the plan may hold from today on (what is left to build). A run that already carried the
   * miss forward finds the future full and carries nothing again.
   */
  readonly open?: number;
  /**
   * What the plan held from today on before anything was carried (the first plan's future days).
   * With it, quantity carried by an earlier run is not carried again, even on a partly planned build.
   */
  readonly baseline?: number;
}

export interface CarryResult {
  /** The full plan: past days as they were, future days with the carried quantity added. */
  readonly plan: readonly PlanDay[];
  /** The quantity moved forward. */
  readonly carried: number;
  /** What did not fit in the open days. */
  readonly unplaced: number;
}

/**
 * Carries what was planned and not built on past days onto the open days from today on. Past days
 * keep their planned quantity, so planned against actual still shows the miss. Output beyond the
 * plan on one past day offsets a miss on another.
 */
export function carryForward(input: CarryInput): CarryResult {
  const past = input.plan.filter((d) => d.day < input.today);
  const future = input.plan.filter((d) => d.day >= input.today);
  const planned = past.reduce((sum, d) => sum + toUnits(d.qty), 0);
  const built = Array.from(input.actual).reduce(
    (sum, [day, qty]) => (day < input.today ? sum + toUnits(qty) : sum),
    0,
  );
  const futureSum = future.reduce((sum, d) => sum + toUnits(d.qty), 0);
  const missed = Math.max(0, planned - built);
  // The future should hold its first plan plus the miss, never more than is left to build.
  const target = Math.min(
    input.open === undefined ? Infinity : toUnits(input.open),
    missed + (input.baseline === undefined ? futureSum : toUnits(input.baseline)),
  );
  const short = Math.min(missed, Math.max(0, target - futureSum));
  if (short === 0) return { plan: mergePlanDays(input.plan), carried: 0, unplaced: 0 };
  const futureLoad = new Map(future.map((d) => [d.day, toUnits(d.qty)]));
  const spread = spreadQuantity({
    qty: fromUnits(short),
    days: input.futureDays,
    mode: 'fill',
    capacity: input.capacity,
    load: (day) => (input.load?.(day) ?? 0) + fromUnits(futureLoad.get(day) ?? 0),
  });
  return {
    plan: mergePlanDays(past, future, spread.days),
    carried: fromUnits(short - toUnits(spread.unplaced)),
    unplaced: spread.unplaced,
  };
}

export interface LineLoad {
  readonly lineId: string;
  readonly day: IsoDate;
  readonly qty: number;
  readonly variantId: string | null;
}

export interface CapacityWarning {
  readonly lineId: string;
  readonly day: IsoDate;
  readonly planned: number;
  readonly capacity: number;
  /** Planned on a day the line does not run. */
  readonly closed: boolean;
}

/**
 * Days a line is planned past what it can make, counting one changeover for every variant after
 * the first that day, and days planned when the line does not run.
 */
export function capacityWarnings(
  lines: readonly LineConfig[],
  calendar: ProgramCalendar,
  loads: readonly LineLoad[],
): CapacityWarning[] {
  const byLine = new Map(lines.map((line) => [line.id, line]));
  const groups = new Map<string, { lineId: string; day: IsoDate; units: number; variants: Set<string> }>();
  for (const load of loads) {
    const key = `${load.lineId}|${load.day}`;
    const group = groups.get(key) ?? {
      lineId: load.lineId,
      day: load.day,
      units: 0,
      variants: new Set<string>(),
    };
    group.units += toUnits(load.qty);
    if (load.variantId) group.variants.add(load.variantId);
    groups.set(key, group);
  }
  const warnings: CapacityWarning[] = [];
  for (const group of groups.values()) {
    const line = byLine.get(group.lineId);
    if (!line || group.units <= 0) continue;
    if (!isLineDay(line, calendar, group.day)) {
      warnings.push({
        lineId: line.id,
        day: group.day,
        planned: fromUnits(group.units),
        capacity: 0,
        closed: true,
      });
      continue;
    }
    const capacity = lineDayCapacity(line, Math.max(0, group.variants.size - 1));
    if (capacity !== null && group.units > toUnits(capacity))
      warnings.push({
        lineId: line.id,
        day: group.day,
        planned: fromUnits(group.units),
        capacity,
        closed: false,
      });
  }
  return warnings.sort((a, b) => a.day.localeCompare(b.day) || a.lineId.localeCompare(b.lineId));
}

export interface MaterialLimit {
  /** The first day the plan needs more than the parts on hand can build. Null when it all fits. */
  readonly firstShortDay: IsoDate | null;
  /** Units planned past what the parts can build. */
  readonly short: number;
}

/** Walks the plan in day order against the units the parts on hand can build. */
export function materialLimit(plan: readonly PlanDay[], buildable: number | null): MaterialLimit {
  if (buildable === null) return { firstShortDay: null, short: 0 };
  let used = 0;
  let firstShortDay: IsoDate | null = null;
  const cap = toUnits(Math.max(0, buildable));
  for (const d of [...plan].sort((a, b) => a.day.localeCompare(b.day))) {
    used += toUnits(d.qty);
    if (used > cap && firstShortDay === null) firstShortDay = d.day;
  }
  return { firstShortDay, short: fromUnits(Math.max(0, used - cap)) };
}

export interface RevisionDay {
  readonly day: IsoDate;
  readonly original: number;
  readonly current: number;
  readonly actual: number | null;
}

/** The original and the latest plan side by side, with output, for each day in the range. */
export function compareRevisions(
  original: readonly PlanDay[],
  current: readonly PlanDay[],
  actual: ReadonlyMap<IsoDate, number>,
  days: readonly IsoDate[],
  today: IsoDate,
): RevisionDay[] {
  const sum = (list: readonly PlanDay[]) => {
    const map = new Map<IsoDate, number>();
    for (const d of list) map.set(d.day, (map.get(d.day) ?? 0) + toUnits(d.qty));
    return map;
  };
  const o = sum(original);
  const c = sum(current);
  return days.map((day) => ({
    day,
    original: fromUnits(o.get(day) ?? 0),
    current: fromUnits(c.get(day) ?? 0),
    actual: day > today ? null : (actual.get(day) ?? 0),
  }));
}

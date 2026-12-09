/**
 * The labor plan formula (docs/crew/SPEC.md 4.9). Pure module: exact fractions as `bigint`, one rounding
 * (half away from zero) at `hours_needed`, an integer ceiling for people, and the Pulse `divRound` for the
 * temp cost in cents.
 *
 *   direct_hours  = planned_units / target_units_per_labor_hour          (exact fraction, per input row)
 *   hours_needed  = round2( sum(direct_hours) + sum(setup_hours) + indirect_allowance )
 *   indirect_allowance = typed hours for the day, else round2(sum(direct_hours) * indirect_bp / 10000)
 *   shift_hours   = paid hours of the site's default shift template (span minus unpaid break), as hours100
 *   people_needed = ceil(hours_needed100 / shift_hours100)
 *   gap           = people_needed - people_scheduled                      (positive = people short)
 *   temp_cost     = divRound(gap * shift_hours100 * temp_rate_cents, 100)  (only when gap > 0)
 *
 * An input with no pace is listed "Add a target pace" and left out of the total, never counted as 0 hours.
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
import { divRound, fromScaled, toScaled } from './money';

export const PLAN_ACTIVITIES = ['kit_build', 'receiving', 'pick_pack', 'other'] as const;
export type PlanActivity = (typeof PLAN_ACTIVITIES)[number];

export const ACTIVITY_LABELS: Readonly<Record<PlanActivity, string>> = {
  kit_build: 'Kit builds',
  receiving: 'Receiving',
  pick_pack: 'Pick and pack',
  other: 'Other work',
};

/** The usual unit of each activity, used when a row or pace names none. */
export const ACTIVITY_UNITS: Readonly<Record<PlanActivity, string>> = {
  kit_build: 'kits',
  receiving: 'cartons',
  pick_pack: 'lines',
  other: 'units',
};

export const isPlanActivity = (value: unknown): value is PlanActivity =>
  typeof value === 'string' && (PLAN_ACTIVITIES as readonly string[]).includes(value);

const ZERO = BigInt(0);
const ONE = BigInt(1);
const HUNDRED = BigInt(100);
const TEN_THOUSAND = BigInt(10_000);
const SIXTY = BigInt(60);

/** An exact fraction n / d with d above zero. */
interface Frac {
  readonly n: bigint;
  readonly d: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < ZERO ? -a : a;
  let y = b < ZERO ? -b : b;
  while (y !== ZERO) [x, y] = [y, x % y];
  return x === ZERO ? ONE : x;
}

function frac(n: bigint, d: bigint): Frac {
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

function add(a: Frac, b: Frac): Frac {
  return frac(a.n * b.d + b.n * a.d, a.d * b.d);
}

/** Hundredths of an hour, rounded half away from zero (the one rounding of 4.9). */
function round2(value: Frac): number {
  return Number(divRound(value.n * HUNDRED, value.d));
}

/** A decimal string such as "16" or "1200.5" as an exact fraction. */
function decimal(text: string, scale: number): Frac {
  return frac(toScaled(text, scale), BigInt(10) ** BigInt(scale));
}

export interface PlanCalcInput {
  /** Any key the caller uses to find the row again (an input id). */
  readonly key: string;
  /** Planned units, a decimal string with up to 3 places. */
  readonly units: string;
  /** Units per labor hour, or null when no pace was found. */
  readonly pace: string | null;
  /** Setup hours, a decimal string with up to 2 places. */
  readonly setupHours: string;
}

export interface PlanCalcDay {
  readonly inputs: readonly PlanCalcInput[];
  /** Typed hours of time not on a job for the day, or null to use `indirectBp`. */
  readonly indirectHours: string | null;
  /** Time not on a job as basis points of direct hours (600 = 6%). */
  readonly indirectBp: number;
  /** Paid minutes of the site's default shift template, or null when the site has none. */
  readonly shiftMinutes: number | null;
  readonly peopleScheduled: number;
  /** Cents an hour for a temp, or null when there is none (or the reader may not see pay). */
  readonly tempRateCents: number | null;
}

export interface PlanCalcResult {
  /** Direct hours per input, in hundredths, for the screen only (the total is rounded once, not from these). */
  readonly directByKey: Readonly<Record<string, number | null>>;
  /** Keys of inputs with no pace: listed "Add a target pace" and left out of the total. */
  readonly missingPace: readonly string[];
  readonly directHours100: number;
  readonly setupHours100: number;
  readonly indirectHours100: number;
  readonly indirectFrom: 'typed' | 'percent';
  readonly hoursNeeded100: number;
  readonly shiftHours100: number | null;
  /** Null when the site has no default shift (then nobody can say how many people). */
  readonly peopleNeeded: number | null;
  /** People short when above zero, people extra when below. Null without people needed. */
  readonly gap: number | null;
  /** Only when people are short and a temp rate is known. */
  readonly tempCostCents: number | null;
}

/** Paid hours of a shift in hundredths: 480 minutes is 800 (8.00 hours). */
export function shiftHours100(paidMinutes: number): number {
  return Number(divRound(BigInt(Math.max(0, Math.round(paidMinutes))) * HUNDRED, SIXTY));
}

/** Integer ceiling of a / b for whole numbers a >= 0 and b > 0. */
export function ceilDiv(a: number, b: number): number {
  if (b <= 0) throw new RangeError('ceilDiv needs a divisor above zero');
  if (a <= 0) return 0;
  return Math.floor((a + b - 1) / b);
}

/** One day of the plan (SPEC 4.9). */
export function calcPlanDay(day: PlanCalcDay): PlanCalcResult {
  let direct: Frac = { n: ZERO, d: ONE };
  let setup: Frac = { n: ZERO, d: ONE };
  const directByKey: Record<string, number | null> = {};
  const missingPace: string[] = [];
  for (const input of day.inputs) {
    setup = add(setup, decimal(input.setupHours || '0', 2));
    if (input.pace === null || toScaled(input.pace, 3) <= ZERO) {
      directByKey[input.key] = null;
      missingPace.push(input.key);
      continue;
    }
    const units = decimal(input.units, 3);
    const pace = decimal(input.pace, 3);
    const rowHours = frac(units.n * pace.d, units.d * pace.n);
    directByKey[input.key] = round2(rowHours);
    direct = add(direct, rowHours);
  }
  const typed = day.indirectHours !== null && day.indirectHours.trim() !== '';
  const indirect: Frac = typed
    ? decimal(day.indirectHours!, 2)
    : frac(
        BigInt(
          round2(frac(direct.n * BigInt(Math.max(0, Math.round(day.indirectBp))), direct.d * TEN_THOUSAND)),
        ),
        HUNDRED,
      );
  const hoursNeeded100 = round2(add(add(direct, setup), indirect));
  const shift100 = day.shiftMinutes === null ? null : shiftHours100(day.shiftMinutes);
  const peopleNeeded = shift100 === null || shift100 <= 0 ? null : ceilDiv(hoursNeeded100, shift100);
  const gap = peopleNeeded === null ? null : peopleNeeded - day.peopleScheduled;
  const tempCostCents =
    gap !== null && gap > 0 && shift100 !== null && day.tempRateCents !== null
      ? Number(divRound(BigInt(gap) * BigInt(shift100) * BigInt(day.tempRateCents), HUNDRED))
      : null;
  return {
    directByKey,
    missingPace,
    directHours100: round2(direct),
    setupHours100: round2(setup),
    indirectHours100: round2(indirect),
    indirectFrom: typed ? 'typed' : 'percent',
    hoursNeeded100,
    shiftHours100: shift100,
    peopleNeeded,
    gap,
    tempCostCents,
  };
}

/** Hundredths of an hour as text: 8500 is "85.00". */
export function hours100Text(hours100: number): string {
  return fromScaled(BigInt(Math.round(hours100)), 2);
}

/** A count of units for the screen: "1,200" or "12.5". */
export function unitsText(units: string): string {
  const [whole, part] = units.split('.');
  const grouped = (whole ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const trimmed = (part ?? '').replace(/0+$/, '');
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}

export type GapState = 'short' | 'extra' | 'even' | 'no_work' | 'no_shift';

/** What a day's card says, in words, and how it is colored (never color alone). */
export function gapState(
  result: Pick<PlanCalcResult, 'gap' | 'hoursNeeded100' | 'peopleNeeded'>,
  hasWork: boolean,
): GapState {
  if (!hasWork) return 'no_work';
  if (result.peopleNeeded === null) return 'no_shift';
  if ((result.gap ?? 0) > 0) return 'short';
  if ((result.gap ?? 0) < 0) return 'extra';
  return 'even';
}

/** "3 people short", "1 person extra", "Right on plan". */
export function gapWords(gap: number | null): string {
  if (gap === null) return 'No default shift';
  if (gap === 0) return 'Right on plan';
  const n = Math.abs(gap);
  return `${n} ${n === 1 ? 'person' : 'people'} ${gap > 0 ? 'short' : 'extra'}`;
}

/** The plain sentence of how the day's numbers came to be, for "How we got this". */
export function explainDay(result: PlanCalcResult, scheduled: number): string {
  const parts = [`${hours100Text(result.directHours100)} hours of work`];
  if (result.setupHours100 > 0) parts.push(`${hours100Text(result.setupHours100)} setup`);
  if (result.indirectHours100 > 0) parts.push(`${hours100Text(result.indirectHours100)} not on a job`);
  const total = `${parts.join(' plus ')} is ${hours100Text(result.hoursNeeded100)} hours.`;
  if (result.peopleNeeded === null || result.shiftHours100 === null)
    return `${total} Pick a default shift for this site to turn hours into people.`;
  const ratio =
    result.shiftHours100 > 0
      ? (result.hoursNeeded100 / result.shiftHours100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
      : '0';
  const people = `${hours100Text(result.hoursNeeded100)} divided by ${hours100Text(result.shiftHours100)} hours a shift is ${ratio}, so ${result.peopleNeeded} ${result.peopleNeeded === 1 ? 'person' : 'people'}.`;
  const gap = result.gap === null ? '' : ` ${scheduled} scheduled: ${gapWords(result.gap).toLowerCase()}.`;
  return `${total} ${people}${gap}`;
}

/* Paces ------------------------------------------------------------------------------------------ */

export interface PaceRow {
  readonly id: string;
  /** null = every site. */
  readonly siteId: string | null;
  readonly activity: string;
  readonly unitLabel: string;
  readonly unitsPerLaborHour: string;
  readonly effectiveFrom: string;
}

export type PaceSource = 'row' | 'pulse' | 'site' | 'all_sites' | 'none';

export interface PickedPace {
  readonly pace: string | null;
  readonly source: PaceSource;
  readonly paceId: string | null;
  readonly since: string | null;
}

/**
 * Where an input's pace comes from (SPEC 4.9): the input row, else the Pulse target pace for its job,
 * else the site's typed pace for the activity in force on the work date, else the all sites pace.
 */
export function pickPace(
  input: {
    readonly pace: string | null;
    readonly pulsePace?: string | null;
    readonly siteId: string;
    readonly activity: string;
    readonly workDate: string;
  },
  paces: readonly PaceRow[],
): PickedPace {
  if (input.pace !== null && input.pace !== '')
    return { pace: input.pace, source: 'row', paceId: null, since: null };
  if (input.pulsePace) return { pace: input.pulsePace, source: 'pulse', paceId: null, since: null };
  const inForce = (siteId: string | null) =>
    paces
      .filter(
        (pace) =>
          pace.siteId === siteId && pace.activity === input.activity && pace.effectiveFrom <= input.workDate,
      )
      .sort((a, b) =>
        a.effectiveFrom < b.effectiveFrom ? 1 : a.effectiveFrom > b.effectiveFrom ? -1 : 0,
      )[0];
  const site = inForce(input.siteId);
  if (site)
    return { pace: site.unitsPerLaborHour, source: 'site', paceId: site.id, since: site.effectiveFrom };
  const all = inForce(null);
  if (all)
    return { pace: all.unitsPerLaborHour, source: 'all_sites', paceId: all.id, since: all.effectiveFrom };
  return { pace: null, source: 'none', paceId: null, since: null };
}

export const PACE_SOURCE_WORDS: Readonly<Record<PaceSource, string>> = {
  row: 'Typed on this row',
  pulse: 'Pulse target pace',
  site: 'This site',
  all_sites: 'All sites',
  none: 'Add a target pace',
};

/* Number checks for typed values ---------------------------------------------------------------- */

/** A typed decimal with at most `places` places, from `min` up, or an error sentence. */
export function readDecimal(
  text: string | number | null | undefined,
  options: { readonly places: number; readonly min?: number; readonly max?: number; readonly above?: number },
): { ok: true; value: string } | { ok: false; message: string } {
  const raw = typeof text === 'number' ? String(text) : (text ?? '').trim().replace(/,/g, '');
  if (raw === '') return { ok: false, message: 'Type a number.' };
  if (!/^\d+(\.\d+)?$/.test(raw)) return { ok: false, message: 'Use a number like 1200 or 16.5.' };
  const decimals = raw.split('.')[1]?.length ?? 0;
  if (decimals > options.places)
    return {
      ok: false,
      message:
        options.places === 0
          ? 'Use a whole number.'
          : `Use at most ${options.places} places after the point.`,
    };
  const value = Number(raw);
  if (options.above !== undefined && !(value > options.above))
    return { ok: false, message: `Use a number above ${options.above}.` };
  if (options.min !== undefined && value < options.min)
    return { ok: false, message: `Use ${options.min} or more.` };
  if (options.max !== undefined && value > options.max)
    return { ok: false, message: `Use ${options.max} or less.` };
  return { ok: true, value: fromScaled(toScaled(raw, options.places), options.places) };
}

/* Signals: new work coming ----------------------------------------------------------------------- */

export interface SignalRow {
  readonly startDate: string;
  readonly peoplePerDay: string | null;
}

export interface SignalMonth {
  /** YYYY-MM */
  readonly month: string;
  readonly count: number;
  /** People per day typed so far, rounded to a whole person. */
  readonly people: number;
  /** Signals with no people per day typed yet. */
  readonly untyped: number;
  readonly sentence: string;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function monthName(month: string): string {
  return MONTHS[Number(month.slice(5, 7)) - 1] ?? month;
}

/** "3 new programs start in January and need about 14 more people per day." (SPEC 8.5), one per month. */
export function signalsByMonth(signals: readonly SignalRow[]): SignalMonth[] {
  const byMonth = new Map<string, { count: number; hundredths: bigint; untyped: number }>();
  for (const signal of signals) {
    const key = signal.startDate.slice(0, 7);
    const entry = byMonth.get(key) ?? { count: 0, hundredths: ZERO, untyped: 0 };
    entry.count += 1;
    if (signal.peoplePerDay === null || signal.peoplePerDay === '') entry.untyped += 1;
    else entry.hundredths += toScaled(signal.peoplePerDay, 2);
    byMonth.set(key, entry);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([month, entry]) => {
      const people = Number(divRound(entry.hundredths, HUNDRED));
      const what = `${entry.count} new ${entry.count === 1 ? 'program starts' : 'programs start'} in ${monthName(month)}`;
      const verb = entry.count === 1 ? 'needs' : 'need';
      const need =
        entry.untyped === entry.count
          ? ` and ${verb} people per day typed in.`
          : ` and ${verb} about ${people} more ${people === 1 ? 'person' : 'people'} per day${entry.untyped > 0 ? `, plus ${entry.untyped} not typed yet` : ''}.`;
      return { month, count: entry.count, people, untyped: entry.untyped, sentence: `${what}${need}` };
    });
}

/** The Home plan panel badge: it counts days, so it says days ("2 days short", never "2 short"). */
export function shortDaysLabel(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'} short`;
}

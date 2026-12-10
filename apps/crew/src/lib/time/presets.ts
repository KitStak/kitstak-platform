/**
 * Labor rules as data (docs/crew/SPEC.md 4.3 to 4.5): the rule set the time engine reads, and the
 * two presets **(choice: two presets plus custom)**. Multipliers are not here: Pulse holds the
 * overtime multiplier and payroll applies pay. Pure module, safe in the browser.
 */

export const ROUNDING_MODES = ['exact', 'nearest', 'worker_favor'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

export const ROUND_INCREMENTS = [5, 6, 10, 15] as const;
export type RoundIncrement = (typeof ROUND_INCREMENTS)[number];

export const PRESETS = ['federal', 'california', 'custom'] as const;
export type RulePreset = (typeof PRESETS)[number];

export type BreakKind = 'meal' | 'rest';

/** One `crew.break_rules` row. */
export interface BreakRule {
  readonly kind: BreakKind;
  readonly nth: number;
  readonly afterWorkedMinutes: number;
  readonly minMinutes: number;
  readonly paid: boolean;
  readonly checked: boolean;
}

/** One `crew.site_rules` row with its break rules: everything the engine needs. */
export interface RuleSet {
  readonly preset: RulePreset;
  readonly roundingMode: RoundingMode;
  readonly roundIncrementMinutes: RoundIncrement | null;
  readonly lateGraceMinutes: number;
  readonly earlyOutGraceMinutes: number;
  readonly shortBreakPaidUnderMinutes: number;
  /** null = no weekly overtime. */
  readonly otWeeklyMinutes: number | null;
  /** null = no daily overtime. */
  readonly otDailyMinutes: number | null;
  /** null = no daily double time. */
  readonly dtDailyMinutes: number | null;
  readonly seventhDayRule: boolean;
  readonly breaks: readonly BreakRule[];
}

/** Fields every preset shares: exact time, 5 minute grace, short meals under 20 minutes paid. */
const COMMON = {
  roundingMode: 'exact',
  roundIncrementMinutes: null,
  lateGraceMinutes: 5,
  earlyOutGraceMinutes: 5,
  shortBreakPaidUnderMinutes: 20,
} as const satisfies Partial<RuleSet>;

/** Federal: overtime after 40 hours in the week, no break rules. */
export const FEDERAL: RuleSet = {
  ...COMMON,
  preset: 'federal',
  otWeeklyMinutes: 2400,
  otDailyMinutes: null,
  dtDailyMinutes: null,
  seventhDayRule: false,
  breaks: [],
};

/**
 * California: overtime after 8 hours a day and 40 a week, double time after 12 hours a day, the
 * seventh day rule, a first meal after 5 hours, a second after 10, and a paid 10 minute rest per 4
 * hours that is not checked (most floors do not punch rest breaks).
 */
export const CALIFORNIA: RuleSet = {
  ...COMMON,
  preset: 'california',
  otWeeklyMinutes: 2400,
  otDailyMinutes: 480,
  dtDailyMinutes: 720,
  seventhDayRule: true,
  breaks: [
    { kind: 'meal', nth: 1, afterWorkedMinutes: 300, minMinutes: 30, paid: false, checked: true },
    { kind: 'meal', nth: 2, afterWorkedMinutes: 600, minMinutes: 30, paid: false, checked: true },
    { kind: 'rest', nth: 1, afterWorkedMinutes: 240, minMinutes: 10, paid: true, checked: false },
  ],
};

export const PRESET_RULES: Readonly<Record<Exclude<RulePreset, 'custom'>, RuleSet>> = {
  federal: FEDERAL,
  california: CALIFORNIA,
};

export const PRESET_LABELS: Readonly<Record<RulePreset, string>> = {
  federal: 'Federal',
  california: 'California',
  custom: 'My own rules',
};

export const PRESET_DESCRIPTIONS: Readonly<Record<RulePreset, string>> = {
  federal: 'Overtime after 40 hours in a week. No daily overtime and no break checks.',
  california:
    'Overtime after 8 hours a day or 40 a week, double time after 12 hours a day, the seventh day rule, and meal break checks.',
  custom: 'Start from a preset and change what you need.',
};

export const ROUNDING_LABELS: Readonly<Record<RoundingMode, string>> = {
  exact: 'Exact, to the minute',
  nearest: 'Nearest',
  worker_favor: 'Always in the worker’s favor',
};

export const ROUNDING_DESCRIPTIONS: Readonly<Record<RoundingMode, string>> = {
  exact: 'No rounding. Time counts from the real clock in to the real clock out.',
  nearest: 'Clock in and clock out move to the nearest step. A tie goes the worker’s way.',
  worker_favor: 'Clock in moves earlier and clock out moves later, to the step. Never shorter.',
};

/** `90` as `1 h 30 min`, `480` as `8 h`. */
export function minutesLabel(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return 'Off';
  const sign = minutes < 0 ? '-' : '';
  const value = Math.abs(minutes);
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  if (hours === 0) return `${sign}${rest} min`;
  return rest === 0 ? `${sign}${hours} h` : `${sign}${hours} h ${rest} min`;
}

/** A plain sentence for each rule set, used on Settings and in "How we got this". */
export function describeRules(rules: RuleSet): string[] {
  const out: string[] = [];
  if (rules.otDailyMinutes !== null)
    out.push(`Overtime after ${minutesLabel(rules.otDailyMinutes)} in a day.`);
  if (rules.dtDailyMinutes !== null)
    out.push(`Double time after ${minutesLabel(rules.dtDailyMinutes)} in a day.`);
  if (rules.otWeeklyMinutes !== null)
    out.push(`Overtime after ${minutesLabel(rules.otWeeklyMinutes)} in a week.`);
  if (rules.seventhDayRule)
    out.push('The seventh day in a row: the first 8 hours are overtime, the rest double time.');
  if (rules.otDailyMinutes === null && rules.dtDailyMinutes === null && rules.otWeeklyMinutes === null)
    out.push('No overtime. Every minute is regular.');
  out.push(
    rules.roundingMode === 'exact'
      ? 'Time counts to the minute.'
      : `${ROUNDING_LABELS[rules.roundingMode]} to ${rules.roundIncrementMinutes ?? 15} minutes.`,
  );
  for (const rule of rules.breaks.filter((entry) => entry.checked)) {
    out.push(
      `${rule.kind === 'meal' ? 'Meal' : 'Rest'} ${rule.nth}: at least ${rule.minMinutes} minutes by ${minutesLabel(rule.afterWorkedMinutes)} worked.`,
    );
  }
  return out;
}

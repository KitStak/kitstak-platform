/**
 * Overtime as data (docs/crew/SPEC.md 4.4): `splitWeek(days, rules)` splits each worked day of one
 * person's overtime week into regular, overtime and double time minutes. Daily rules first, then
 * the weekly line runs over regular minutes only, so no minute is overtime twice. Exempt people get
 * every minute regular. Buckets always add up to the worked minutes. Pure module.
 */
import type { RuleSet } from './presets';

export interface WorkedDay {
  readonly date: string;
  readonly workedMinutes: number;
}

export interface SplitDay {
  readonly date: string;
  readonly workedMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  /** Why the day split as it did, in plain words ("How we got this"). */
  readonly why: readonly string[];
}

export interface SplitWeek {
  readonly days: readonly SplitDay[];
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly workedMinutes: number;
}

type OvertimeRules = Pick<
  RuleSet,
  'otWeeklyMinutes' | 'otDailyMinutes' | 'dtDailyMinutes' | 'seventhDayRule'
>;

const hours = (minutes: number): string => {
  const value = Math.round((minutes / 60) * 100) / 100;
  return `${value} ${value === 1 ? 'hour' : 'hours'}`;
};

/** `days` are the days of one site week in date order (missing days count as not worked). */
export function splitWeek(
  days: readonly WorkedDay[],
  rules: OvertimeRules,
  options: { readonly exempt?: boolean } = {},
): SplitWeek {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  let runningRegular = 0;
  let streak = 0;
  const out: SplitDay[] = [];
  for (const day of ordered) {
    const d = Math.max(0, day.workedMinutes);
    streak = d > 0 ? streak + 1 : 0;
    if (options.exempt) {
      out.push({
        date: day.date,
        workedMinutes: d,
        regularMinutes: d,
        otMinutes: 0,
        dtMinutes: 0,
        why: d > 0 ? ['Overtime exempt: every minute is regular.'] : [],
      });
      continue;
    }
    let ot: number;
    let dt: number;
    let regCandidate: number;
    const why: string[] = [];
    if (rules.seventhDayRule && streak === 7) {
      ot = Math.min(d, 480);
      dt = Math.max(0, d - 480);
      regCandidate = 0;
      why.push(
        `Seventh day in a row: ${hours(ot)} overtime${dt > 0 ? ` and ${hours(dt)} double time` : ''}.`,
      );
    } else {
      dt = rules.dtDailyMinutes !== null ? Math.max(0, d - rules.dtDailyMinutes) : 0;
      ot =
        rules.otDailyMinutes !== null
          ? Math.max(0, Math.min(d, rules.dtDailyMinutes ?? d) - rules.otDailyMinutes)
          : 0;
      regCandidate = d - ot - dt;
      if (ot > 0) why.push(`${hours(ot)} past ${hours(rules.otDailyMinutes ?? 0)} in the day is overtime.`);
      if (dt > 0)
        why.push(`${hours(dt)} past ${hours(rules.dtDailyMinutes ?? 0)} in the day is double time.`);
    }
    let regular = regCandidate;
    if (rules.otWeeklyMinutes !== null && regCandidate > 0) {
      const room = Math.max(0, rules.otWeeklyMinutes - runningRegular);
      regular = Math.min(regCandidate, room);
      const weekly = regCandidate - regular;
      if (weekly > 0) {
        ot += weekly;
        why.push(
          `${hours(weekly)} past ${hours(rules.otWeeklyMinutes)} of regular time in the week is overtime.`,
        );
      }
    }
    runningRegular += regular;
    if (d > 0 && why.length === 0) why.push('All regular.');
    out.push({
      date: day.date,
      workedMinutes: d,
      regularMinutes: regular,
      otMinutes: ot,
      dtMinutes: dt,
      why,
    });
  }
  const sum = (key: 'regularMinutes' | 'otMinutes' | 'dtMinutes' | 'workedMinutes') =>
    out.reduce((total, day) => total + day[key], 0);
  return {
    days: out,
    regularMinutes: sum('regularMinutes'),
    otMinutes: sum('otMinutes'),
    dtMinutes: sum('dtMinutes'),
    workedMinutes: sum('workedMinutes'),
  };
}

import { isoOf } from '@/lib/dates';

/** The three billing runs of a month and the share of the month's billing on each. */
const RUNS = [
  { day: 6, share: 0.4 },
  { day: 15, share: 0.35 },
  { day: 24, share: 0.25 },
] as const;

/**
 * The billing runs of one month that fall between the day after the opening and the end of last
 * month, their shares scaled up to the whole month. The opening is a fixed number of days before
 * today, so it can land after a run day, and the runs left must still bill all the month needs; a
 * month whose run days are all before the opening bills once, on the first day after it.
 */
export function runsIn(
  year: number,
  month: number,
  firstDay: string,
  lastDay: string,
): { date: string; share: number }[] {
  const inside = (date: string) => date >= firstDay && date <= lastDay;
  const runs = RUNS.map((run) => ({ date: isoOf(year, month, run.day), share: run.share })).filter((run) =>
    inside(run.date),
  );
  if (runs.length === 0)
    return firstDay.startsWith(isoOf(year, month, 1).slice(0, 8)) && inside(firstDay)
      ? [{ date: firstDay, share: 1 }]
      : [];
  const total = runs.reduce((sum, run) => sum + run.share, 0);
  return runs.map((run) => ({ date: run.date, share: run.share / total }));
}

/**
 * The seed's checks on each month's profit after the volume step. A month with neither income nor
 * costs is left out: the opening entry has only balance sheet lines, and when the opening is the
 * last day of a month that month shows up with nothing in it.
 */
export function monthChecks(rows: readonly { revenue: bigint; costs: bigint }[]): {
  everyMonthProfitable: boolean;
  marginsBetween10And25: boolean;
} {
  const zero = BigInt(0);
  const trading = rows.filter((row) => row.revenue !== zero || row.costs !== zero);
  return {
    everyMonthProfitable: trading.every((row) => row.revenue > row.costs),
    marginsBetween10And25: trading.every(
      (row) =>
        row.revenue > zero &&
        Number(row.revenue - row.costs) * 100 >= Number(row.revenue) * 10 &&
        Number(row.revenue - row.costs) * 100 <= Number(row.revenue) * 25,
    ),
  };
}

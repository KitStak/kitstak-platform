/**
 * "Out" days on the workload (docs/crew/SPEC.md 8.3): approved time off from KitStak Crew, marked on
 * each person's week so nobody plans work on a day someone is away. Pure, for tests. The days come
 * from `GET /api/v1/time-off`, which answers no days when Crew is not here (fail soft).
 */
import { addDaysIso, parseIsoDate, type IsoDate } from '@/lib/dates';

/** One approved day out. No type and no reason: Crew never shares them. */
export interface OutDay {
  readonly userId: string;
  readonly date: IsoDate;
  /** False for part of a day. */
  readonly fullDay: boolean;
}

export interface OutWeek {
  readonly days: readonly { readonly date: IsoDate; readonly fullDay: boolean }[];
  /** "Out Mon, Tue", "Out all week", "Out part of Wed". */
  readonly label: string;
  /** Spelled out for screen readers and the tooltip: "Out Monday Dec 7 and Tuesday Dec 8". */
  readonly detail: string;
}

const SHORT_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const LONG_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

/** user id, then week start, then that week's days out, in date order. */
export function outDaysByWeek(
  days: readonly OutDay[],
  weeks: readonly IsoDate[],
): Map<string, Map<IsoDate, OutWeek>> {
  const out = new Map<string, Map<IsoDate, OutWeek>>();
  for (const week of weeks) {
    const end = addDaysIso(week, 6);
    const byUser = new Map<string, { date: IsoDate; fullDay: boolean }[]>();
    for (const day of days) {
      if (day.date < week || day.date > end) continue;
      const list = byUser.get(day.userId) ?? [];
      if (!list.some((entry) => entry.date === day.date)) list.push({ date: day.date, fullDay: day.fullDay });
      byUser.set(day.userId, list);
    }
    for (const [userId, list] of byUser) {
      list.sort((a, b) => a.date.localeCompare(b.date));
      const weeksOf = out.get(userId) ?? new Map<IsoDate, OutWeek>();
      weeksOf.set(week, { days: list, label: outLabel(week, list), detail: outDetail(list) });
      out.set(userId, weeksOf);
    }
  }
  return out;
}

function outLabel(
  week: IsoDate,
  days: readonly { readonly date: IsoDate; readonly fullDay: boolean }[],
): string {
  const workdays = Array.from({ length: 5 }, (_, index) => addDaysIso(week, index));
  if (workdays.every((date) => days.some((day) => day.date === date && day.fullDay))) return 'Out all week';
  if (days.length === 1 && days[0] && !days[0].fullDay)
    return `Out part of ${SHORT_DAY.format(parseIsoDate(days[0].date))}`;
  return `Out ${days.map((day) => `${SHORT_DAY.format(parseIsoDate(day.date))}${day.fullDay ? '' : ' (part)'}`).join(', ')}`;
}

function outDetail(days: readonly { readonly date: IsoDate; readonly fullDay: boolean }[]): string {
  const parts = days.map(
    (day) => `${LONG_DAY.format(parseIsoDate(day.date))}${day.fullDay ? '' : ', part of the day'}`,
  );
  if (parts.length <= 1) return `Out ${parts[0] ?? ''}`.trim();
  return `Out ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

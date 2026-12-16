import { addDays, isPlannableDay } from '@kitstak/programs-engine/calendar';
import type { ProgramCalendar } from '@kitstak/programs-engine/types';

export interface ProductionPlan {
  planned: number;
  built: number;
  fulfilled: number;
  builds: number;
  finished: number;
  deadline: string;
  short: boolean;
  remaining: number;
  scheduled: number;
  minutes: number | null;
}

export interface ScheduledOrder {
  day: string;
  key: string;
  remaining: number;
  held: boolean;
}

export function productionMetrics(
  rows: readonly ProductionPlan[],
  output: readonly { day: string; units: number }[],
  today: string,
  calendar: ProgramCalendar,
  held: boolean,
  capacity: number,
  orders: readonly ScheduledOrder[] = [],
) {
  const sum = (read: (row: ProductionPlan) => number) =>
    Number(rows.reduce((total, row) => total + read(row), 0).toFixed(3));
  const schedule = Array.from({ length: 14 }, (_, index) => {
    const day = addDays(today, index);
    const entries = orders.filter((order) => order.day === day);
    return {
      day,
      working: isPlannableDay(calendar, day),
      orders: entries,
      remaining: Number(entries.reduce((total, row) => total + row.remaining, 0).toFixed(3)),
    };
  });
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(today, index - 6);
    return { day, units: output.find((item) => item.day === day)?.units ?? 0 };
  });
  const week = Number(days.reduce((total, item) => total + item.units, 0).toFixed(3));
  // Include off-calendar output days and scheduled zero-output days in the pace.
  const workDays = days.filter(({ day, units }) => units > 0 || isPlannableDay(calendar, day)).length;
  const remaining = sum((row) => row.remaining);
  const deadline =
    calendar.activeTo ??
    rows
      .map((row) => row.deadline)
      .sort()
      .at(-1) ??
    null;
  let projected: string | null = null;
  if (!held && remaining > 0 && week > 0) {
    let count = Math.ceil((Math.round(remaining * 1000) * workDays) / Math.round(week * 1000));
    // Allow projections beyond the deadline so late plans stay visible.
    const future = { ...calendar, activeTo: null };
    for (let i = 1; i <= 3660; i++) {
      const day = addDays(today, i);
      if (isPlannableDay(future, day) && --count === 0) {
        projected = day;
        break;
      }
    }
  }
  const hours = rows.some((row) => row.scheduled > 0 && !row.minutes)
    ? null
    : rows.reduce((total, row) => total + row.scheduled * (row.minutes ?? 0), 0) / 60;
  return {
    schedule,
    days,
    week,
    deadline,
    projected,
    remaining,
    capacity,
    hours,
    short: rows.some((row) => row.short),
    planned: sum((row) => row.planned),
    fulfilled: sum((row) => row.fulfilled),
    built: sum((row) => row.built),
    builds: sum((row) => row.builds),
    finished: sum((row) => row.finished),
  };
}

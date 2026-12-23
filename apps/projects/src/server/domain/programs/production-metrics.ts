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

export interface ProductionAlert {
  readonly id: string;
  readonly tone: 'risk' | 'warning';
  readonly text: string;
}

interface AlertInput {
  readonly held: boolean;
  readonly today: string;
  readonly workOrders: readonly {
    readonly number: string;
    readonly status: string;
    readonly late: boolean;
    readonly holdReason: string | null;
  }[];
  readonly shortages: number;
  readonly unknown: number;
  readonly capacity: number;
  readonly series: readonly { readonly day: string; readonly hours: number | null }[];
  readonly deadline: string | null;
  readonly projected: string | null;
  readonly remaining: number;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Things the team should act on, most urgent first. Plain sentences, no numbering. */
export function productionAlerts(input: AlertInput): ProductionAlert[] {
  const alerts: ProductionAlert[] = [];
  if (input.held) alerts.push({ id: 'paused', tone: 'risk', text: 'This program is paused.' });
  const late = input.workOrders.filter((w) => w.late);
  if (late.length)
    alerts.push({
      id: 'late',
      tone: 'risk',
      text: `${plural(late.length, 'work order is', 'work orders are')} past due: ${late
        .slice(0, 3)
        .map((w) => w.number)
        .join(', ')}${late.length > 3 ? ' and more' : ''}.`,
    });
  const holds = input.workOrders.filter((w) => w.status === 'hold');
  if (holds.length)
    alerts.push({
      id: 'holds',
      tone: 'risk',
      text:
        holds.length === 1
          ? `${holds[0]!.number} is on hold${holds[0]!.holdReason ? `: ${holds[0]!.holdReason}` : ''}.`
          : `${holds.length} work orders are on hold.`,
    });
  if (input.shortages)
    alerts.push({
      id: 'shortages',
      tone: 'risk',
      text: `${plural(input.shortages, 'component is', 'components are')} short for the open work.`,
    });
  if (input.deadline && input.projected && input.projected > input.deadline && input.remaining > 0)
    alerts.push({
      id: 'behind',
      tone: 'warning',
      text: 'At the current pace, work finishes after the target date.',
    });
  if (input.capacity > 0) {
    const over = input.series.filter(
      (d) => d.day >= input.today && d.hours !== null && d.hours > input.capacity,
    );
    if (over.length)
      alerts.push({
        id: 'capacity',
        tone: 'warning',
        text: `${plural(over.length, 'day is', 'days are')} planned over capacity.`,
      });
  }
  if (input.unknown)
    alerts.push({
      id: 'materials',
      tone: 'warning',
      text: `Material stock is unknown for ${plural(input.unknown, 'variant', 'variants')}.`,
    });
  return alerts;
}

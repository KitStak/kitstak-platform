/**
 * The labor plan against the week grid (polish round 3): one headline over the grid so the builder
 * sees "Thu Dec 3: 18 short" before reading 21 shift cards, and the week's scheduled hours against
 * the plan's hours. Pure, so the grid and the tests read it the same way.
 */
export interface PlanDayInput {
  readonly date: string;
  readonly hasWork: boolean;
  readonly peopleNeeded: number | null;
  readonly scheduled: number;
  readonly gap: number | null;
  readonly hoursNeeded100: number;
  readonly tempCostCents: number | null;
}

export interface WeekPlanSummary {
  /** Hours the plan needs on days with work, in hundredths. */
  readonly planHours100: number;
  /** Scheduled paid minutes on those same days. */
  readonly scheduledMinutes: number;
  /** Days from today on that are people short, in date order. */
  readonly shortDays: readonly {
    readonly date: string;
    readonly short: number;
    readonly needed: number;
    readonly scheduled: number;
  }[];
  readonly peopleShort: number;
  /** Temp cost to cover the short days, or null when the reader may not see pay or no rate is known. */
  readonly tempCostCents: number | null;
}

export function summarizeWeekPlan(
  days: readonly PlanDayInput[],
  scheduledMinutesByDate: Readonly<Record<string, number>>,
  today: string,
): WeekPlanSummary {
  const planned = days.filter((day) => day.hasWork && day.peopleNeeded !== null);
  const shortDays = planned
    .filter((day) => day.date >= today && (day.gap ?? 0) > 0)
    .map((day) => ({
      date: day.date,
      short: day.gap ?? 0,
      needed: day.peopleNeeded ?? 0,
      scheduled: day.scheduled,
    }));
  const costs = planned
    .filter((day) => day.date >= today && (day.gap ?? 0) > 0)
    .map((day) => day.tempCostCents);
  return {
    planHours100: planned.reduce((sum, day) => sum + day.hoursNeeded100, 0),
    scheduledMinutes: planned.reduce((sum, day) => sum + (scheduledMinutesByDate[day.date] ?? 0), 0),
    shortDays,
    peopleShort: shortDays.reduce((sum, day) => sum + day.short, 0),
    tempCostCents:
      costs.length > 0 && costs.every((cost) => cost !== null)
        ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
        : null,
  };
}

/** "24 of 24 filled", or "20 of 24 filled, 4 open". */
export function fillLabel(assigned: number, headcount: number): string {
  const open = Math.max(0, headcount - assigned);
  return open > 0 ? `${assigned} of ${headcount} filled, ${open} open` : `${assigned} of ${headcount} filled`;
}

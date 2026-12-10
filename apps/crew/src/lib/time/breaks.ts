/**
 * Meal and rest break checks (docs/crew/SPEC.md 4.5). For each checked rule of a time card:
 * **Meal missed** when worked minutes pass `after_worked_minutes` and the nth meal did not start by
 * then; **Meal short** when the nth meal started in time but was under `min_minutes`. Crew flags
 * these; it does not work out premium pay **(choice)**, and it never deducts a meal nobody took.
 * Rest rules are not punched on most floors, so unchecked rules are never flagged. Pure module.
 */
import type { BreakRule } from './presets';
import type { Segment } from './segments';

export type BreakFlag = 'meal_missed' | 'meal_short';

export interface MealTaken {
  /** Worked minutes (work plus paid breaks) before the meal started, in seconds. */
  readonly startedAtWorkedSeconds: number;
  readonly seconds: number;
}

/** The meals of a day in time order, with the worked time before each one. */
export function mealsOf(segments: readonly Segment[]): MealTaken[] {
  const meals: MealTaken[] = [];
  let worked = 0;
  for (const segment of [...segments].sort((a, b) => a.startAt.getTime() - b.startAt.getTime())) {
    if (segment.breakKind === 'meal' && segment.kind !== 'work')
      meals.push({ startedAtWorkedSeconds: worked, seconds: segment.seconds });
    if (segment.kind === 'work' || segment.kind === 'paid_break') worked += segment.seconds;
  }
  return meals;
}

export interface BreakCheck {
  readonly flag: BreakFlag;
  readonly nth: number;
  /** Plain words for the time card. */
  readonly text: string;
}

export function checkBreaks(
  rules: readonly BreakRule[],
  segments: readonly Segment[],
  workedMinutes: number,
): BreakCheck[] {
  const meals = mealsOf(segments);
  const out: BreakCheck[] = [];
  for (const rule of rules
    .filter((entry) => entry.checked && entry.kind === 'meal')
    .sort((a, b) => a.nth - b.nth)) {
    if (workedMinutes <= rule.afterWorkedMinutes) continue;
    const meal = meals[rule.nth - 1];
    if (!meal || meal.startedAtWorkedSeconds > rule.afterWorkedMinutes * 60) {
      out.push({
        flag: 'meal_missed',
        nth: rule.nth,
        text: `Meal ${rule.nth} did not start by ${Math.round((rule.afterWorkedMinutes / 60) * 10) / 10} hours worked.`,
      });
      continue;
    }
    if (meal.seconds < rule.minMinutes * 60)
      out.push({
        flag: 'meal_short',
        nth: rule.nth,
        text: `Meal ${rule.nth} was ${Math.floor(meal.seconds / 60)} minutes, under ${rule.minMinutes}.`,
      });
  }
  return out;
}

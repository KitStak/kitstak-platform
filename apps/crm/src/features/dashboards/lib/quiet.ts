/**
 * When a widget has nothing worth drawing (docs/design/UI-NOISE.md, rule 4). Pure.
 */
import type { InsightValueColumn } from '@/server/services/contracts/dashboard-insights';
import { describeAggregate } from './format';

/** 0 that only means "nothing yet": no goal to miss and no earlier period to compare with. */
export function isNothingYet(input: { readonly total: number; readonly hasGoal: boolean; readonly hasComparison: boolean }): boolean {
  return input.total === 0 && !input.hasGoal && !input.hasComparison;
}

/** A total or a count needs no caption; an average, median, lowest or highest value does. */
export function numbersCaption(aggregate: string, valueColumn: InsightValueColumn | null): string | null {
  if (!valueColumn || aggregate === 'count' || aggregate === 'sum') return null;
  return describeAggregate(aggregate, valueColumn, []);
}

/** Only people with a result are ranked: a row at 0 is not a place on the board. */
export function rankedRows<T extends { readonly value: number }>(rows: readonly T[]): readonly T[] {
  return rows.filter((row) => row.value !== 0);
}

/** The points that would be visible. Lines keep their zeros (they are points in time); bars and slices do not. */
export function visiblePoints<T extends { readonly value: number }>(chartType: string, points: readonly T[]): readonly T[] {
  const hasValue = points.some((point) => point.value !== 0);
  if (!hasValue) return [];
  return chartType === 'line' || chartType === 'area' ? points : points.filter((point) => point.value !== 0);
}

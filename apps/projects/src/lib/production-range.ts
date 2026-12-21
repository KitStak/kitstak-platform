/** Date ranges for the Production overview charts: today, this week, next 14 days, month, custom. */
import {
  addDays,
  daysBetween,
  endOfMonth,
  startOfMonth,
  startOfWeek,
} from '@kitstak/programs-engine/calendar';
import { isIsoDate } from './dates';
import type { IsoDate } from './program-types';

export const PRODUCTION_RANGES = ['today', 'week', '14d', 'month', 'custom'] as const;
export type ProductionRangeKind = (typeof PRODUCTION_RANGES)[number];

export const PRODUCTION_RANGE_LABELS: Readonly<Record<ProductionRangeKind, string>> = {
  today: 'Today',
  week: 'This week',
  '14d': 'Next 14 days',
  month: 'This month',
  custom: 'Custom',
};

/** The longest custom range, so a chart never draws more than about three months of days. */
export const MAX_RANGE_DAYS = 92;
export const DEFAULT_PRODUCTION_RANGE: ProductionRangeKind = 'week';

export interface ProductionRange {
  readonly kind: ProductionRangeKind;
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export function isRangeKind(value: unknown): value is ProductionRangeKind {
  return typeof value === 'string' && (PRODUCTION_RANGES as readonly string[]).includes(value);
}

/** Resolves a range against today. A bad or missing custom range falls back to this week. */
export function resolveRange(
  kind: ProductionRangeKind | null | undefined,
  today: IsoDate,
  from?: string | null,
  to?: string | null,
): ProductionRange {
  switch (kind ?? DEFAULT_PRODUCTION_RANGE) {
    case 'today':
      return { kind: 'today', from: today, to: today };
    case '14d':
      return { kind: '14d', from: today, to: addDays(today, 13) };
    case 'month':
      return { kind: 'month', from: startOfMonth(today), to: endOfMonth(today) };
    case 'custom': {
      if (from && to && isIsoDate(from) && isIsoDate(to) && from <= to) {
        const end = daysBetween(from, to) >= MAX_RANGE_DAYS ? addDays(from, MAX_RANGE_DAYS - 1) : to;
        return { kind: 'custom', from, to: end };
      }
      return resolveRange('week', today);
    }
    default: {
      const start = startOfWeek(today);
      return { kind: 'week', from: start, to: addDays(start, 6) };
    }
  }
}

/** The query string for a range, for the API and the page URL. */
export function rangeQuery(range: Pick<ProductionRange, 'kind' | 'from' | 'to'>): string {
  const params = new URLSearchParams({ range: range.kind });
  if (range.kind === 'custom') {
    params.set('from', range.from);
    params.set('to', range.to);
  }
  return params.toString();
}

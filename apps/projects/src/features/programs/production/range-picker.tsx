'use client';
/** Picks the date range for the Production overview: today, this week, next 14 days, month or custom. */
import { ToggleGroup } from '@/components/ui/toggle-group';
import { IsoDatePicker } from '@/components/ui/iso-date-picker';
import {
  MAX_RANGE_DAYS,
  PRODUCTION_RANGE_LABELS,
  PRODUCTION_RANGES,
  resolveRange,
  type ProductionRange,
  type ProductionRangeKind,
} from '@/lib/production-range';
import type { IsoDate } from '@/lib/program-types';

const OPTIONS = PRODUCTION_RANGES.map((value) => ({ value, label: PRODUCTION_RANGE_LABELS[value] }));

export function RangePicker({
  value,
  today,
  onChange,
}: {
  readonly value: ProductionRange;
  readonly today: IsoDate;
  readonly onChange: (range: ProductionRange) => void;
}) {
  function pick(kind: ProductionRangeKind) {
    onChange(kind === 'custom' ? { kind, from: value.from, to: value.to } : resolveRange(kind, today));
  }
  function custom(from: string | null, to: string | null) {
    if (!from || !to) return;
    const [start, end] = from <= to ? [from, to] : [to, from];
    onChange(resolveRange('custom', today, start, end));
  }
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <ToggleGroup size="sm" label="Date range" value={value.kind} onValueChange={pick} options={OPTIONS} />
      {value.kind === 'custom' && (
        <div className="flex items-center gap-1.5 text-sm">
          <IsoDatePicker
            aria-label="Start date"
            value={value.from}
            onChange={(from) => custom(from, value.to)}
            className="w-36"
          />
          <span className="text-fg-muted">to</span>
          <IsoDatePicker
            aria-label="End date"
            value={value.to}
            onChange={(to) => custom(value.from, to)}
            className="w-36"
          />
          <span className="text-xs text-fg-muted">Up to {MAX_RANGE_DAYS} days</span>
        </div>
      )}
    </div>
  );
}

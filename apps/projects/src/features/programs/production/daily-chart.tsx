'use client';
/**
 * A day by day bar chart for the Production overview. One axis, thin bars with rounded tops, a
 * legend for two series, and a hover or focus readout of the day's values. A hidden table
 * carries the same numbers for screen readers.
 */
import { useState } from 'react';
import { cn } from '@/components/ui';

export interface DailySeries {
  readonly name: string;
  readonly color: string;
}

export interface DailyPoint {
  readonly day: string;
  /** One value per series; null means no value yet (a day still to come). */
  readonly values: readonly (number | null)[];
  readonly muted?: boolean;
}

const qty = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const dayLabel = (day: string, long = false) =>
  new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
    weekday: long ? 'short' : undefined,
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
/** The axis shows the day of the month only, so labels fit narrow bars. The full date is in each bar's label. */
const axisLabel = (day: string) => String(Number(day.slice(8)));

export function DailyChart({
  label,
  series,
  points,
  unit,
  today,
  height = 128,
  limit,
  limitLabel,
}: {
  readonly label: string;
  readonly series: readonly DailySeries[];
  readonly points: readonly DailyPoint[];
  readonly unit: string;
  readonly today: string;
  readonly height?: number;
  /** A reference line (daily capacity), on the same axis as the bars. */
  readonly limit?: number | null;
  readonly limitLabel?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(0, limit ?? 0, ...points.flatMap((p) => p.values.map((v) => v ?? 0)));
  const step = Math.max(1, Math.ceil(points.length / 14));
  const shown = hover === null ? null : points[hover];
  const totals = series.map((_, i) => points.reduce((sum, p) => sum + (p.values[i] ?? 0), 0));
  return (
    <figure className="m-0 min-w-0">
      <div className="mb-2 flex min-h-5 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex flex-wrap gap-x-4 gap-y-1" aria-hidden={series.length < 2}>
          {series.length > 1 &&
            series.map((s) => (
              <span key={s.name} className="flex items-center gap-1.5 text-fg-secondary">
                <span className="size-2.5 rounded-[2px]" style={{ backgroundColor: s.color }} />
                {s.name}
              </span>
            ))}
          {limit ? (
            <span className="flex items-center gap-1.5 text-fg-secondary">
              <span className="h-0 w-3 border-t-2 border-dashed border-fg-muted" />
              {limitLabel}
            </span>
          ) : null}
        </div>
        <p className="tabular-nums text-fg-secondary" aria-live="polite">
          {shown ? (
            <>
              <strong className="font-semibold text-fg">{dayLabel(shown.day, true)}</strong>
              {series.map((s, i) => (
                <span key={s.name}>
                  {' · '}
                  {s.name} {shown.values[i] === null ? 'not yet' : qty(shown.values[i]!)}
                </span>
              ))}
            </>
          ) : (
            series.map((s, i) => (
              <span key={s.name}>
                {i > 0 ? ' · ' : ''}
                {s.name} {qty(totals[i] ?? 0)} {unit}
              </span>
            ))
          )}
        </p>
      </div>
      <div
        className="relative flex items-end gap-px border-b border-border-subtle"
        style={{ height }}
        onMouseLeave={() => setHover(null)}
      >
        {limit && peak > 0 ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-fg-muted/60"
            style={{ bottom: (100 * limit) / peak + '%' }}
          />
        ) : null}
        {points.map((point, index) => (
          <div
            key={point.day}
            tabIndex={0}
            role="img"
            aria-label={`${dayLabel(point.day, true)}: ${series
              .map((s, i) => `${s.name} ${point.values[i] === null ? 'not yet' : qty(point.values[i]!)}`)
              .join(', ')}`}
            onMouseEnter={() => setHover(index)}
            onFocus={() => setHover(index)}
            onBlur={() => setHover(null)}
            className={cn(
              'flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] rounded-t-sm px-0.5 outline-none focus-visible:outline-2 focus-visible:outline-focus',
              hover === index && 'bg-hover',
            )}
          >
            {series.map((s, i) => {
              const value = point.values[i];
              return (
                <span
                  key={s.name}
                  className="block w-full max-w-4 rounded-t-[4px]"
                  style={{
                    backgroundColor: s.color,
                    opacity: point.muted ? 0.45 : 1,
                    height: value && peak ? Math.max((100 * value) / peak, 1.5) + '%' : 0,
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-px text-[11px] text-fg-muted" aria-hidden>
        {points.map((point, index) => (
          <span
            key={point.day}
            className={cn(
              'min-w-0 flex-1 truncate text-center',
              point.day === today && 'font-semibold text-fg',
            )}
          >
            {index % step === 0 || point.day === today ? axisLabel(point.day) : ''}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            {series.map((s) => (
              <th key={s.name} scope="col">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.day}>
              <th scope="row">{dayLabel(point.day, true)}</th>
              {series.map((s, i) => (
                <td key={s.name}>{point.values[i] === null ? 'Not yet' : qty(point.values[i]!)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

'use client';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CalendarDays } from 'lucide-react';
import { formatPeriod, parsePeriod, type Period } from '@/lib/ask/period';
import { cn } from '@/components/ui';
import { browserToday } from './use-ask';

/** The periods one press away. Each is read by the same rules as a typed question. */
const PRESETS: readonly string[] = [
  'This month',
  'Last month',
  'This quarter',
  'Last quarter',
  'This year',
  'Last year',
];

export const CHIP_CLASS = cn(
  'inline-flex h-8 items-center gap-1.5 rounded-full border border-border-default bg-app px-3 text-sm font-medium text-fg',
  'transition-colors duration-[var(--duration-fast)] hover:border-border-strong hover:bg-hover',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-10',
);

const DATE_CLASS = cn(
  'h-9 rounded-lg border border-border-input bg-panel px-2 text-sm text-fg',
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
);

/**
 * The period of an answer as a chip. Pressing it opens the common periods and two date fields, in
 * place: the answer below is asked again for the period picked.
 */
export function AskPeriodChip({
  period,
  open,
  onOpenChange,
  onPick,
}: {
  readonly period: Period;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (period: Period) => void;
}) {
  const menuId = useId();
  const [from, setFrom] = useState(period.from);
  const [to, setTo] = useState(period.to);
  const valid = from !== '' && to !== '' && from <= to;
  const wrapRef = useRef<HTMLSpanElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);

  // Open, it closes like any menu: Esc, or a press anywhere outside it. Esc gives the chip the focus back.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onOpenChange(false);
      chipRef.current?.focus();
    };
    const onPress = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onPress);
    };
  }, [open, onOpenChange]);

  const pick = (picked: Period) => {
    onOpenChange(false);
    onPick(picked);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The outer search form must not read this as its own submit.
    event.stopPropagation();
    if (valid) pick({ from, to });
  };

  return (
    <span ref={wrapRef} className="relative inline-flex">
      <button
        ref={chipRef}
        type="button"
        data-testid="ask-period-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          setFrom(period.from);
          setTo(period.to);
          onOpenChange(!open);
        }}
        className={CHIP_CLASS}
      >
        <CalendarDays aria-hidden className="size-3.5 text-icon" />
        {formatPeriod(period)}
      </button>
      {open ? (
        <div
          id={menuId}
          role="dialog"
          aria-label="Change date range"
          data-testid="ask-period-menu"
          className="absolute top-full left-0 z-20 mt-2 w-[min(88vw,320px)] rounded-2xl border border-border-default bg-panel p-3 text-left shadow-lg"
        >
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((words) => {
              const found = parsePeriod(words, browserToday());
              if (!found) return null;
              const current = found.period.from === period.from && found.period.to === period.to;
              return (
                <button
                  key={words}
                  type="button"
                  aria-pressed={current}
                  onClick={() => pick(found.period)}
                  className={cn(
                    'h-8 rounded-full border px-3 text-sm transition-colors duration-[var(--duration-fast)] pointer-coarse:h-10',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                    current
                      ? 'border-border-strong bg-selected font-medium text-fg'
                      : 'border-border-subtle text-fg-secondary hover:bg-hover hover:text-fg',
                  )}
                >
                  {words}
                </button>
              );
            })}
          </div>
          <form
            onSubmit={onSubmit}
            className="mt-3 flex flex-wrap items-end gap-2 border-t border-border-subtle pt-3"
          >
            <label className="flex flex-col gap-1 text-xs text-fg-secondary">
              From
              <input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(event) => setFrom(event.target.value)}
                className={DATE_CLASS}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-fg-secondary">
              To
              <input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(event) => setTo(event.target.value)}
                className={DATE_CLASS}
              />
            </label>
            <button
              type="submit"
              disabled={!valid}
              className={cn(
                'h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg transition-colors hover:bg-primary-hover',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50',
              )}
            >
              Apply
            </button>
          </form>
        </div>
      ) : null}
    </span>
  );
}

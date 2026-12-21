'use client';
/** The Schedule as a month: each day's builds and units. Drag a build to another day to move it. */
import { useState } from 'react';
import { cn } from '@/components/ui';
import type { IsoDate } from '@/lib/program-types';
import {
  actualOn,
  closedReason,
  isOpenDay,
  originalOn,
  qtyOn,
  qtyText,
  type PlanBuildDTO,
} from '@/lib/production-plan';
import type { CapacityWarning } from '@/lib/production-schedule';
import { PlanDayEditor } from './plan-day-editor';
import type { PlanViewProps } from './plan-table';

export interface PlanEditProps extends PlanViewProps {
  readonly warnings: readonly CapacityWarning[];
  readonly onMove: (buildId: string, from: IsoDate, to: IsoDate, qty?: number) => void;
  readonly onSplit: (buildId: string, day: IsoDate, parts: number) => void;
}

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DRAG_TYPE = 'application/x-kitstak-plan';

export function readDrag(event: React.DragEvent): { buildId: string; day: IsoDate } | null {
  try {
    const raw = event.dataTransfer.getData(DRAG_TYPE);
    const value = raw ? (JSON.parse(raw) as { buildId?: unknown; day?: unknown }) : null;
    return value && typeof value.buildId === 'string' && typeof value.day === 'string'
      ? { buildId: value.buildId, day: value.day as IsoDate }
      : null;
  } catch {
    return null;
  }
}

export function PlanCalendar(props: PlanEditProps) {
  const { dto, days, builds, plans, editable, warnings, onMove } = props;
  const [over, setOver] = useState<IsoDate | null>(null);
  const month = (days[Math.floor(days.length / 2)] ?? dto.from).slice(0, 7);
  const lineName = new Map([...dto.lines, ...dto.retiredLines].map((l) => [l.id, l.name]));
  return (
    <div className="overflow-x-auto" data-testid="plan-calendar">
      <div className="grid min-w-[760px] grid-cols-7 overflow-hidden rounded-lg border border-border-subtle">
        {WEEK.map((name) => (
          <div
            key={name}
            className="border-b border-border-subtle px-2 py-1.5 text-xs font-medium text-fg-muted"
          >
            {name}
          </div>
        ))}
        {days.map((day) => {
          const inMonth = day.slice(0, 7) === month;
          const closed = !isOpenDay(dto, null, day);
          const reason = closedReason(dto, null, day);
          const dayWarnings = warnings.filter((w) => w.day === day);
          const droppable = editable && day >= dto.today;
          const entries = builds
            .map((build) => ({ build, qty: qtyOn(plans.get(build.id), day) }))
            .filter((e) => e.qty > 0 || (day <= dto.today && actualOn(dto, e.build.id, day) > 0));
          return (
            <div
              key={day}
              className={cn(
                'min-h-28 space-y-1 border-b border-r border-border-subtle p-1.5 [&:nth-child(7n)]:border-r-0',
                closed && 'bg-sunken',
                over === day && 'outline outline-2 -outline-offset-2 outline-primary',
              )}
              onDragOver={(e) => {
                if (!droppable || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setOver(day);
              }}
              onDragLeave={() => setOver((d) => (d === day ? null : d))}
              onDrop={(e) => {
                setOver(null);
                const from = readDrag(e);
                if (!droppable || !from) return;
                e.preventDefault();
                onMove(from.buildId, from.day, day);
              }}
              data-day={day}
            >
              <div className="flex items-baseline justify-between gap-1">
                <span
                  className={cn(
                    'text-xs tabular-nums',
                    day === dto.today
                      ? 'rounded border border-primary px-1 font-semibold text-fg'
                      : inMonth
                        ? 'text-fg-secondary'
                        : 'text-fg-muted',
                  )}
                >
                  {Number(day.slice(8))}
                </span>
                {reason && <span className="truncate text-xs text-fg-muted">{reason}</span>}
              </div>
              {entries.map(({ build, qty }) => (
                <CalendarChip key={build.id} {...props} build={build} day={day} qty={qty} />
              ))}
              {dayWarnings.map((w) => (
                <p key={w.lineId} className="text-xs font-medium text-danger-text">
                  {w.closed
                    ? `${lineName.get(w.lineId) ?? 'Line'} is closed`
                    : `${lineName.get(w.lineId) ?? 'Line'} over by ${qtyText(w.planned - w.capacity)}`}
                </p>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CalendarChip({
  dto,
  build,
  day,
  qty,
  editable,
  showOriginal,
  shortFrom,
  onSet,
  onMove,
  onSplit,
}: PlanEditProps & { readonly build: PlanBuildDTO; readonly day: IsoDate; readonly qty: number }) {
  const short = build.variantId ? shortFrom.get(build.variantId) : undefined;
  const isShort = short !== undefined && day >= short && qty > 0;
  const built = day <= dto.today ? actualOn(dto, build.id, day) : null;
  const original = showOriginal ? originalOn(dto, build.id, day) : qty;
  const canEdit = editable && !build.finished && day >= dto.today;
  const body = (
    <>
      <span className="block truncate font-medium text-fg">{build.key}</span>
      <span className={cn('block tabular-nums', isShort ? 'text-warning-text' : 'text-fg-secondary')}>
        {qty === 0 && built !== null ? `${qtyText(built)} built` : qtyText(qty)}
        {qty !== 0 && built !== null && ` · ${qtyText(built)} built`}
        {original !== qty && ` · was ${qtyText(original)}`}
      </span>
      {isShort && <span className="block text-warning-text">Short of parts</span>}
    </>
  );
  const className =
    'block w-full rounded border border-border-subtle bg-panel px-1.5 py-1 text-left text-xs outline-none focus-visible:border-primary';
  if (!canEdit) return <div className={className}>{body}</div>;
  return (
    <PlanDayEditor
      build={build}
      day={day}
      qty={qty}
      today={dto.today}
      unit={dto.unit}
      edit={{
        set: (value) => onSet(build.id, day, value),
        move: (to, value) => onMove(build.id, day, to, value),
        split: (parts) => onSplit(build.id, day, parts),
      }}
    >
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ buildId: build.id, day }));
          e.dataTransfer.effectAllowed = 'move';
        }}
        className={cn(className, 'cursor-grab hover:border-border-strong active:cursor-grabbing')}
        aria-label={`${build.key}, ${qtyText(qty)} ${dto.unit}. Open to change, move or split.`}
      >
        {body}
      </button>
    </PlanDayEditor>
  );
}

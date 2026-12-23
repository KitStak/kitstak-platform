'use client';
/**
 * The Schedule as a timeline: builds grouped by line, a bar on each planned day, the line's load
 * above its builds, and the customer date. Drag a bar sideways to shift the build's plan.
 */
import { useState } from 'react';
import { daysBetween, shortDate } from '@kitstak/programs-engine';
import { cn } from '@/components/ui';
import type { IsoDate } from '@/lib/program-types';
import {
  actualOn,
  closedReason,
  isOpenDay,
  lineDay,
  originalOn,
  planSpan,
  qtyOn,
  qtyText,
  type PlanBuildDTO,
} from '@/lib/production-plan';
import { DRAG_TYPE, readDrag, type PlanEditProps } from './plan-calendar';
import { PlanDayEditor } from './plan-day-editor';

export interface PlanTimelineProps extends PlanEditProps {
  readonly onShift: (buildId: string, days: number) => void;
}

export function PlanTimeline(props: PlanTimelineProps) {
  const { dto, days, builds, plans } = props;
  const groups = [
    ...dto.lines.map((line) => ({ id: line.id as string | null, name: line.name, active: true })),
    ...dto.retiredLines.map((line) => ({ id: line.id as string | null, name: line.name, active: false })),
    { id: null, name: 'No line', active: false },
  ]
    .map((group) => ({ ...group, builds: builds.filter((b) => (b.lineId ?? null) === group.id) }))
    .filter((group) => group.active || group.builds.length > 0);
  const template = { gridTemplateColumns: `14rem repeat(${days.length}, minmax(2.75rem, 1fr))` };
  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle" data-testid="plan-timeline">
      <div className="grid min-w-max text-xs tabular-nums" style={template}>
        <div className="sticky left-0 z-10 border-b border-border-subtle bg-panel px-3 py-2 font-medium text-fg-muted">
          Line and build
        </div>
        {days.map((day) => (
          <div
            key={day}
            className={cn(
              'border-b border-border-subtle px-1 py-2 text-center text-fg-muted',
              !isOpenDay(dto, null, day) && 'bg-sunken',
              day === dto.today && 'font-semibold text-fg',
            )}
            title={closedReason(dto, null, day) ?? undefined}
          >
            {day.slice(8) === '01' || day === days[0] ? shortDate(day) : Number(day.slice(8))}
          </div>
        ))}
        {groups.map((group) => (
          <TimelineGroup key={group.id ?? 'none'} {...props} group={group} plans={plans} />
        ))}
      </div>
    </div>
  );
}

function TimelineGroup(
  props: PlanTimelineProps & {
    readonly group: {
      readonly id: string | null;
      readonly name: string;
      readonly active: boolean;
      readonly builds: readonly PlanBuildDTO[];
    };
  },
) {
  const { dto, days, plans, group } = props;
  return (
    <>
      <div className="sticky left-0 z-10 border-b border-border-subtle bg-panel px-3 py-2 text-sm font-semibold text-fg">
        {group.name}
      </div>
      {days.map((day) => {
        if (!group.id || !group.active)
          return <div key={day} className="border-b border-border-subtle" aria-hidden />;
        const load = lineDay(dto, plans, group.id, day);
        const over =
          load.planned > 0 && (!load.open || (load.capacity !== null && load.planned > load.capacity));
        return (
          <div
            key={day}
            className={cn(
              'border-b border-border-subtle px-1 py-2 text-center',
              !load.open && 'bg-sunken',
              over ? 'font-semibold text-danger-text' : 'text-fg-muted',
            )}
            title={
              !load.open
                ? (closedReason(dto, group.id, day) ?? 'Line does not run')
                : load.capacity === null
                  ? `${qtyText(load.planned)} planned`
                  : `${qtyText(load.planned)} of ${qtyText(load.capacity)}`
            }
          >
            {load.planned > 0 ? qtyText(load.planned) : ''}
          </div>
        );
      })}
      {group.builds.map((build) => (
        <TimelineRow key={build.id} {...props} build={build} />
      ))}
    </>
  );
}

function TimelineRow(props: PlanTimelineProps & { readonly build: PlanBuildDTO }) {
  const { dto, days, plans, build, editable, showOriginal, shortFrom, onSet, onMove, onSplit, onShift } =
    props;
  const [target, setTarget] = useState<IsoDate | null>(null);
  const plan = plans.get(build.id);
  const span = planSpan(plan);
  const late = Boolean(build.dueOn && span && span.last > build.dueOn);
  const parent = build.splitFromId ? dto.builds.find((b) => b.id === build.splitFromId) : undefined;
  const short = build.variantId ? shortFrom.get(build.variantId) : undefined;
  const canEdit = editable && !build.finished;
  return (
    <>
      <div className="sticky left-0 z-10 border-b border-border-subtle bg-panel px-3 py-1.5">
        <span className="block truncate text-sm font-medium text-fg">{build.key}</span>
        <span className="block truncate text-fg-muted">
          {[build.variantName ?? build.title, build.workOrderRef, parent ? `Split from ${parent.key}` : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {late && <span className="block text-danger-text">Plan runs past the customer date</span>}
      </div>
      {days.map((day) => {
        const qty = qtyOn(plan, day);
        const original = showOriginal ? originalOn(dto, build.id, day) : 0;
        const built = day <= dto.today ? actualOn(dto, build.id, day) : 0;
        const future = day >= dto.today;
        const isShort = short !== undefined && day >= short && qty > 0;
        const bar = (
          <span className="flex h-full flex-col justify-end gap-0.5 px-0.5 py-1">
            <span className={cn('text-center', isShort ? 'text-warning-text' : 'text-fg-secondary')}>
              {qty > 0 ? qtyText(qty) : ''}
            </span>
            <span
              className={cn('block h-1.5 rounded-sm', qty > 0 ? '' : 'bg-transparent')}
              style={qty > 0 ? { background: isShort ? 'var(--warning)' : 'var(--chart-1)' } : undefined}
            />
            {showOriginal && (
              <span
                className={cn(
                  'block h-1 rounded-sm border',
                  original > 0 ? 'border-dashed border-fg-muted' : 'border-transparent',
                )}
                title={original > 0 ? `First plan ${qtyText(original)}` : undefined}
              />
            )}
            {day <= dto.today && built > 0 && (
              <span className="text-center text-success-text">{qtyText(built)}</span>
            )}
          </span>
        );
        return (
          <div
            key={day}
            className={cn(
              'relative min-h-14 border-b border-border-subtle',
              !isOpenDay(dto, build.lineId, day) && 'bg-sunken',
              target === day && 'outline outline-2 -outline-offset-2 outline-primary',
              build.dueOn === day && 'border-r-2 border-r-danger',
            )}
            title={build.dueOn === day ? `Customer date ${shortDate(day)}` : undefined}
            onDragOver={(e) => {
              if (!canEdit || !future || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
              e.preventDefault();
              setTarget(day);
            }}
            onDragLeave={() => setTarget((d) => (d === day ? null : d))}
            onDrop={(e) => {
              setTarget(null);
              const from = readDrag(e);
              if (!canEdit || !from || from.buildId !== build.id || !future) return;
              e.preventDefault();
              onShift(build.id, daysBetween(from.day, day));
            }}
          >
            {canEdit && future && qty > 0 ? (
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
                  className="h-full w-full cursor-grab outline-none focus-visible:outline-2 focus-visible:outline-focus active:cursor-grabbing"
                  aria-label={`${build.key}, ${qtyText(qty)} ${dto.unit} on ${shortDate(day)}. Open to change, move or split. Drag to shift the plan.`}
                >
                  {bar}
                </button>
              </PlanDayEditor>
            ) : (
              bar
            )}
          </div>
        );
      })}
    </>
  );
}

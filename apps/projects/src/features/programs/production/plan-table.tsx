'use client';
/** The Schedule as a table: a row per build, a column per day, and a box to type each day's units. */
import { shortDate, weekdayName } from '@kitstak/programs-engine';
import { cn } from '@/components/ui';
import type { IsoDate } from '@/lib/program-types';
import {
  actualOn,
  closedReason,
  dayTotals,
  isOpenDay,
  lineDay,
  originalOn,
  qtyOn,
  qtyText,
  unplanned,
  type PlanBuildDTO,
  type ProductionPlanDTO,
} from '@/lib/production-plan';
import type { PlanDay } from '@/lib/production-schedule';

export interface PlanViewProps {
  readonly dto: ProductionPlanDTO;
  readonly days: readonly IsoDate[];
  readonly builds: readonly PlanBuildDTO[];
  readonly plans: ReadonlyMap<string, readonly PlanDay[]>;
  readonly showOriginal: boolean;
  readonly editable: boolean;
  readonly shortFrom: ReadonlyMap<string, IsoDate>;
  readonly onSet: (buildId: string, day: IsoDate, qty: number) => void;
}

const lineName = (dto: ProductionPlanDTO, id: string | null) =>
  (id && [...dto.lines, ...dto.retiredLines].find((l) => l.id === id)?.name) || 'No line';

export function PlanTable({
  dto,
  days,
  builds,
  plans,
  showOriginal,
  editable,
  shortFrom,
  onSet,
}: PlanViewProps) {
  const head = 'sticky left-0 z-10 bg-panel';
  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle" data-testid="plan-table">
      <table className="w-max min-w-full border-collapse text-sm tabular-nums">
        <thead>
          <tr className="border-b border-border-subtle text-xs text-fg-muted">
            <th scope="col" className={cn(head, 'min-w-56 px-3 py-2 text-left font-medium')}>
              Build
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Left to plan
            </th>
            {days.map((day) => (
              <th
                key={day}
                scope="col"
                className={cn(
                  'min-w-16 px-2 py-2 text-right font-medium',
                  day === dto.today && 'font-semibold text-fg',
                  !isOpenDay(dto, null, day) && 'bg-sunken',
                )}
                title={closedReason(dto, null, day) ?? undefined}
              >
                <span className="block">{weekdayName(day).slice(0, 3)}</span>
                <span className="block">{shortDate(day)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {builds.map((build) => {
            const plan = plans.get(build.id);
            const left = unplanned(build, plan, dto.today);
            const short = build.variantId ? shortFrom.get(build.variantId) : undefined;
            return (
              <tr key={build.id} className="border-b border-border-subtle last:border-b-0">
                <th scope="row" className={cn(head, 'px-3 py-2 text-left font-normal')}>
                  <span className="block font-medium text-fg">{build.key}</span>
                  <span className="block text-xs text-fg-muted">
                    {build.variantName ?? build.title} · {lineName(dto, build.lineId)}
                  </span>
                </th>
                <td
                  className={cn(
                    'px-3 py-2 text-right',
                    left < 0 ? 'text-danger-text' : left > 0 ? 'text-fg' : 'text-fg-muted',
                  )}
                >
                  {left < 0 ? `${qtyText(-left)} over` : qtyText(left)}
                </td>
                {days.map((day) => (
                  <PlanCellView
                    key={day}
                    dto={dto}
                    build={build}
                    day={day}
                    qty={qtyOn(plan, day)}
                    showOriginal={showOriginal}
                    editable={editable && !build.finished && day >= dto.today}
                    short={short !== undefined && day >= short}
                    onSet={onSet}
                  />
                ))}
              </tr>
            );
          })}
        </tbody>
        <tfoot className="border-t border-border-default text-xs">
          <TotalRow
            label="Planned"
            days={days}
            value={(day) => qtyText(dayTotals(dto, plans, day).current)}
          />
          {showOriginal && (
            <TotalRow
              label="First plan"
              days={days}
              value={(day) => qtyText(dayTotals(dto, plans, day).original)}
            />
          )}
          <TotalRow
            label="Built"
            days={days}
            value={(day) => {
              const actual = dayTotals(dto, plans, day).actual;
              return actual === null ? '' : qtyText(actual);
            }}
          />
          {dto.lines.map((line) => (
            <tr key={line.id}>
              <th scope="row" className={cn(head, 'px-3 py-1.5 text-left font-normal text-fg-secondary')}>
                {line.name}
              </th>
              <td />
              {days.map((day) => {
                const load = lineDay(dto, plans, line.id, day);
                const over =
                  load.planned > 0 &&
                  (!load.open || (load.capacity !== null && load.planned > load.capacity));
                return (
                  <td
                    key={day}
                    className={cn(
                      'px-2 py-1.5 text-right',
                      !load.open && 'bg-sunken',
                      over ? 'font-semibold text-danger-text' : 'text-fg-muted',
                    )}
                    title={!load.open ? (closedReason(dto, line.id, day) ?? 'Line does not run') : undefined}
                  >
                    {!load.open
                      ? load.planned > 0
                        ? `${qtyText(load.planned)} closed`
                        : ''
                      : load.capacity === null
                        ? qtyText(load.planned)
                        : `${qtyText(load.planned)} of ${qtyText(load.capacity)}`}
                  </td>
                );
              })}
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

function TotalRow({
  label,
  days,
  value,
}: {
  readonly label: string;
  readonly days: readonly IsoDate[];
  readonly value: (day: IsoDate) => string;
}) {
  return (
    <tr>
      <th
        scope="row"
        className="sticky left-0 z-10 bg-panel px-3 py-1.5 text-left font-medium text-fg-secondary"
      >
        {label}
      </th>
      <td />
      {days.map((day) => (
        <td key={day} className="px-2 py-1.5 text-right text-fg-secondary">
          {value(day)}
        </td>
      ))}
    </tr>
  );
}

function PlanCellView({
  dto,
  build,
  day,
  qty,
  showOriginal,
  editable,
  short,
  onSet,
}: {
  readonly dto: ProductionPlanDTO;
  readonly build: PlanBuildDTO;
  readonly day: IsoDate;
  readonly qty: number;
  readonly showOriginal: boolean;
  readonly editable: boolean;
  readonly short: boolean;
  readonly onSet: (buildId: string, day: IsoDate, qty: number) => void;
}) {
  const closed = !isOpenDay(dto, build.lineId, day);
  const original = showOriginal ? originalOn(dto, build.id, day) : qty;
  const built = day <= dto.today ? actualOn(dto, build.id, day) : 0;
  const changed = showOriginal && original !== qty;
  function commit(text: string) {
    const value = text.trim() === '' ? 0 : Number(text);
    if (!Number.isFinite(value) || value < 0 || value === qty) return;
    onSet(build.id, day, value);
  }
  return (
    <td
      className={cn('px-1.5 py-1 text-right align-top', closed && 'bg-sunken')}
      title={closed ? (closedReason(dto, build.lineId, day) ?? 'Line does not run') : undefined}
    >
      {editable ? (
        <input
          key={`${qty}`}
          aria-label={`${build.key} on ${shortDate(day)}`}
          inputMode="decimal"
          defaultValue={qty > 0 ? String(qty) : ''}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.currentTarget.value = qty > 0 ? String(qty) : '';
              e.currentTarget.blur();
            }
          }}
          className={cn(
            'h-7 w-16 rounded border border-border-input bg-panel px-1.5 text-right text-sm tabular-nums outline-none focus-visible:border-primary',
            short && qty > 0 && 'text-warning-text',
            closed && qty > 0 && 'text-danger-text',
          )}
        />
      ) : (
        <span className={cn('block py-1', qty > 0 ? 'text-fg' : 'text-fg-muted')}>
          {qty > 0 ? qtyText(qty) : ''}
        </span>
      )}
      {changed && <span className="block text-xs text-fg-muted">{`was ${qtyText(original)}`}</span>}
      {day <= dto.today && (qty > 0 || built > 0) && (
        <span className={cn('block text-xs', built < qty ? 'text-warning-text' : 'text-success-text')}>
          {`${qtyText(built)} built`}
        </span>
      )}
    </td>
  );
}

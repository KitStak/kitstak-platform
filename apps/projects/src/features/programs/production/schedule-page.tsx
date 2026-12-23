'use client';
/**
 * Production > Schedule. The day plan in three views (calendar, timeline, table) with one shared
 * draft: edits, moves and splits stay on this page until Save changes sends them as one plan
 * version. Auto plan and Carry forward save at once. The repeating build rules sit underneath.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { shortDate } from '@kitstak/programs-engine';
import { Button, IconButton, Select, Switch, cn } from '@/components/ui';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useServerAction } from '@/lib/hooks/use-action';
import { useProductionPlan } from '@/lib/hooks/use-programs';
import { qk } from '@/lib/query-keys';
import { routes } from '@/lib/routes';
import type { IsoDate, ScheduleDTO } from '@/lib/program-types';
import {
  SCHEDULE_VIEWS,
  draftChanges,
  materialShortDays,
  overPlanned,
  planSpan,
  plansFor,
  qtyText,
  rangeDays,
  shownBuilds,
  stepAnchor,
  unplanned,
  viewRange,
  warningsFor,
  withDay,
  withMove,
  withShift,
  withSplit,
  type PlanDraft,
  type ProductionPlanDTO,
  type ScheduleView,
} from '@/lib/production-plan';
import { autoPlanAction, carryForwardAction, savePlanAction } from '@/server/actions/production-lines';
import { ScheduleTab } from '../schedule/schedule-tab';
import { useCurrentProgram } from '../program-context';
import { PlanCalendar } from './plan-calendar';
import { PlanTable } from './plan-table';
import { PlanTimeline } from './plan-timeline';

type EditKind = 'manual' | 'move' | 'split';
type AutoMode = 'fill' | 'even';
const AUTO_OPTIONS = [
  { value: 'fill', label: 'Fill each day' },
  { value: 'even', label: 'Spread evenly' },
];
const VIEW_OPTIONS = SCHEDULE_VIEWS.map((v) => ({ value: v.id, label: v.label }));
const EMPTY: PlanDraft = new Map();

export function SchedulePage({
  initialPlan,
  initialView,
  initialSchedules,
}: {
  readonly initialPlan: ProductionPlanDTO;
  readonly initialView: ScheduleView;
  readonly initialSchedules: readonly ScheduleDTO[];
}) {
  const { key } = useCurrentProgram();
  const router = useRouter();
  const params = useSearchParams();
  const [view, setView] = useState<ScheduleView>(initialView);
  const [anchor, setAnchor] = useState<IsoDate>(initialPlan.today);
  const [showOriginal, setShowOriginal] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(EMPTY);
  const [kinds, setKinds] = useState<ReadonlySet<EditKind>>(new Set());
  const [autoMode, setAutoMode] = useState<AutoMode>('fill');
  const range = viewRange(view, anchor);
  const first = range.from === initialPlan.from && range.to === initialPlan.to;
  const query = useProductionPlan(key, range, first ? { initialData: initialPlan } : undefined);
  const dto = query.data ?? initialPlan;
  const dirty = draft.size > 0;

  const plans = useMemo(() => plansFor(dto, draft), [dto, draft]);
  const builds = useMemo(() => shownBuilds(dto, plans), [dto, plans]);
  const warnings = useMemo(() => warningsFor(dto, plans), [dto, plans]);
  const shortFrom = useMemo(() => materialShortDays(dto, plans), [dto, plans]);
  const days = useMemo(() => rangeDays(dto.from, dto.to), [dto.from, dto.to]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const invalidate = [qk.program(key)];
  const save = useServerAction(savePlanAction, {
    errorTitle: "Couldn't save the plan",
    invalidate,
    onSuccess: () => {
      setDraft(EMPTY);
      setKinds(new Set());
    },
    successMessage: 'Plan saved',
  });
  const auto = useServerAction(autoPlanAction, {
    errorTitle: "Couldn't plan the builds",
    invalidate,
    successMessage: (r) =>
      r.revision === null
        ? 'Nothing left to plan'
        : r.unplaced > 0
          ? `Planned. ${qtyText(r.unplaced)} ${dto.unit} did not fit before the line's last open day.`
          : 'Planned',
  });
  const carry = useServerAction(carryForwardAction, {
    errorTitle: "Couldn't carry forward",
    invalidate,
    successMessage: (r) =>
      r.carried > 0
        ? `Moved ${qtyText(r.carried)} ${dto.unit} to the next open days`
        : 'Nothing to carry forward',
  });
  const busy = save.pending || auto.pending || carry.pending;
  const editable = dto.canPlan && !busy;

  function edit(kind: EditKind, next: PlanDraft) {
    setDraft(next);
    setKinds((current) => new Set(current).add(kind));
  }
  function pickView(next: ScheduleView) {
    setView(next);
    const inRange = dto.today >= dto.from && dto.today <= dto.to;
    setAnchor(next === 'calendar' ? anchor : inRange ? dto.today : dto.from);
    const search = new URLSearchParams(params?.toString());
    search.set('view', next);
    router.replace(`?${search.toString()}`, { scroll: false });
  }
  async function saveDraft() {
    const changes = draftChanges(draft);
    const source: EditKind = kinds.has('split')
      ? 'split'
      : kinds.size === 1 && kinds.has('move')
        ? 'move'
        : 'manual';
    await save.run({ key, source, changes });
  }
  // Auto plan fills a line's free time, so it only takes builds on a line with a rate.
  const rated = new Set(dto.lines.filter((l) => l.ratePerHour !== null).map((l) => l.id));
  const toPlan = dto.builds.filter(
    (b) =>
      !b.finished &&
      !b.held &&
      b.lineId !== null &&
      rated.has(b.lineId) &&
      unplanned(b, plans.get(b.id), dto.today) > 0,
  );
  const over = overPlanned(dto, draft);
  const late = dto.builds.filter((b) => {
    const span = planSpan(plans.get(b.id));
    return !b.finished && b.dueOn !== null && span !== null && span.last > b.dueOn;
  });

  const viewProps = {
    dto,
    days,
    builds,
    plans,
    showOriginal,
    editable,
    shortFrom,
    warnings,
    onSet: (buildId: string, day: IsoDate, qty: number) =>
      edit('manual', withDay(dto, draft, buildId, day, qty)),
    onMove: (buildId: string, from: IsoDate, to: IsoDate, qty?: number) =>
      edit('move', withMove(dto, draft, buildId, from, to, qty)),
    onSplit: (buildId: string, day: IsoDate, parts: number) =>
      edit('split', withSplit(dto, draft, buildId, day, parts)),
    onShift: (buildId: string, shift: number) => edit('move', withShift(dto, draft, buildId, shift)),
  };

  return (
    <div
      className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-6 sm:px-6"
      data-testid="schedule-page"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold text-fg">Production schedule</h2>
        {dto.revision && (
          <span className="text-sm text-fg-muted">
            {`Plan version ${dto.revision.number} · ${shortDate(dto.revision.at.slice(0, 10) as IsoDate)}`}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {dirty ? (
            <>
              <span className="text-sm font-medium text-fg">
                {draft.size === 1 ? '1 build changed' : `${draft.size} builds changed`}
              </span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDraft(EMPTY)}>
                Discard
              </Button>
              <Button size="sm" disabled={busy || over.length > 0} onClick={saveDraft}>
                Save changes
              </Button>
            </>
          ) : (
            dto.canPlan &&
            dto.lines.length > 0 && (
              <>
                <Select
                  aria-label="How to plan"
                  size="sm"
                  className="w-36"
                  value={autoMode}
                  onValueChange={(v) => setAutoMode(v as AutoMode)}
                  options={AUTO_OPTIONS}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || toPlan.length === 0}
                  onClick={() =>
                    auto.run({ key, buildIds: toPlan.slice(0, 200).map((b) => b.id), mode: autoMode })
                  }
                >
                  {toPlan.length > 0
                    ? `Plan ${toPlan.length} ${toPlan.length === 1 ? 'build' : 'builds'}`
                    : 'All planned'}
                </Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => carry.run({ key })}>
                  Carry forward
                </Button>
              </>
            )
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup size="sm" label="View" value={view} onValueChange={pickView} options={VIEW_OPTIONS} />
        <div className="flex items-center gap-1">
          <IconButton
            size="sm"
            variant="ghost"
            label="Earlier"
            onClick={() => setAnchor(stepAnchor(view, anchor, -1))}
            icon={<ChevronLeft aria-hidden />}
          />
          <Button size="sm" variant="ghost" onClick={() => setAnchor(dto.today)}>
            Today
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            label="Later"
            onClick={() => setAnchor(stepAnchor(view, anchor, 1))}
            icon={<ChevronRight aria-hidden />}
          />
        </div>
        <span className="text-sm font-medium tabular-nums text-fg">{rangeLabel(view, range)}</span>
        <Switch
          className="ml-auto"
          size="sm"
          checked={showOriginal}
          onCheckedChange={setShowOriginal}
          label="Show first plan"
        />
      </div>

      <PlanWarnings
        dto={dto}
        warnings={warnings.length}
        over={over.map((b) => b.key)}
        late={late.map((b) => b.key)}
        short={[...shortFrom].map(([variantId, day]) => ({
          name: dto.materials.find((m) => m.variantId === variantId)?.name ?? 'A variant',
          day,
        }))}
        programKey={key}
      />

      <div className={cn(query.isFetching && !query.isLoading && 'opacity-70')} aria-busy={query.isFetching}>
        {builds.length === 0 ? (
          <p className="rounded-lg border border-border-subtle px-4 py-10 text-center text-sm text-fg-muted">
            No open builds to plan.
          </p>
        ) : view === 'calendar' ? (
          <PlanCalendar {...viewProps} />
        ) : view === 'timeline' ? (
          <PlanTimeline {...viewProps} />
        ) : (
          <PlanTable {...viewProps} />
        )}
      </div>

      <div className="border-t border-border-subtle pt-5">
        <ScheduleTab initialSchedules={initialSchedules} embedded />
      </div>
    </div>
  );
}

function rangeLabel(view: ScheduleView, range: { from: IsoDate; to: IsoDate }): string {
  if (view === 'calendar') {
    const mid = new Date(`${range.from}T00:00:00Z`);
    mid.setUTCDate(mid.getUTCDate() + 15);
    return mid.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return `${shortDate(range.from)} to ${shortDate(range.to)}`;
}

function PlanWarnings({
  dto,
  warnings,
  over,
  late,
  short,
  programKey,
}: {
  readonly dto: ProductionPlanDTO;
  readonly warnings: number;
  readonly over: readonly string[];
  readonly late: readonly string[];
  readonly short: readonly { readonly name: string; readonly day: IsoDate }[];
  readonly programKey: string;
}) {
  const items: { id: string; text: string; tone: 'danger' | 'warning' }[] = [];
  if (over.length)
    items.push({
      id: 'over',
      tone: 'danger',
      text: `More planned than is left to build: ${over.join(', ')}`,
    });
  if (warnings)
    items.push({
      id: 'cap',
      tone: 'danger',
      text:
        warnings === 1
          ? '1 line day is over capacity or closed'
          : `${warnings} line days are over capacity or closed`,
    });
  for (const s of short)
    items.push({
      id: `short-${s.name}`,
      tone: 'warning',
      text: `${s.name} runs short of parts on ${shortDate(s.day)}`,
    });
  if (late.length)
    items.push({ id: 'late', tone: 'warning', text: `Plan runs past the customer date: ${late.join(', ')}` });
  if (dto.lines.length === 0 && items.length === 0)
    return (
      <p className="text-sm text-fg-secondary">
        <Link
          href={routes.production(programKey, 'lines')}
          className="text-fg-link underline-offset-2 hover:underline"
        >
          Add a production line
        </Link>{' '}
        to check each day against what it can build.
      </p>
    );
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm" aria-label="Plan warnings">
      {items.map((item) => (
        <li key={item.id} className={item.tone === 'danger' ? 'text-danger-text' : 'text-warning-text'}>
          {item.text}
        </li>
      ))}
    </ul>
  );
}

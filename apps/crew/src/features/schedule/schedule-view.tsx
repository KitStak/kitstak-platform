'use client';
/**
 * The week grid (docs/crew/SPEC.md 6.1 `/schedule`). Shifts by template across the top, people by
 * area below, days across. Builders drag a person onto a shift, or click an open slot and pick
 * someone; warnings show on the chips in words. Below 768 px the grid becomes a day list.
 */
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarOff,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eraser,
  Plus,
  Send,
  Sparkles,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Badge,
  Button,
  Combobox,
  ConfirmDialog,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  toast,
  Tooltip,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { Teach } from '@/components/crew/teach';
import {
  addShiftsFromTemplatesAction,
  assignPersonAction,
  clearDraftAction,
  copyLastWeekAction,
  fillOpenSpotsAction,
  removeShiftAction,
  unassignPersonAction,
  updateShiftAction,
} from '@/server/actions/schedule';
import type { ScheduleWeekDto } from '@/server/domain/schedule';
import type { AssignmentDto, ShiftDto } from '@/server/domain/schedule-dto';
import { addDays, formatDate } from '@/lib/dates';
import { hoursLabel } from '@/lib/schedule';
import { shortDay } from '@/lib/notices';
import { useRun } from '@/features/people/bits';
import {
  AddCrewDialog,
  AddShiftDialog,
  FillGapDialog,
  PublishDialog,
  ReasonDialog,
  type ReasonAsk,
} from './schedule-dialogs';
import type { PlanGapDto } from '@/server/domain/plan';
import Link from 'next/link';
import { routes } from '@/lib/routes';
import type { TargetNeedsDto } from '@/server/domain/skills-reads';
import { NeedsChips } from '@/features/skills/needs-chips';
import { ShieldCheck } from 'lucide-react';
import { fillLabel, summarizeWeekPlan } from '@/lib/schedule-plan';
import { formatCents } from '@/lib/money';

export interface PersonOption {
  readonly value: string;
  readonly label: string;
  readonly number: string;
  readonly areaName: string | null;
}

const OTHER = '__other__';

function StatusBadge({ week }: { readonly week: ScheduleWeekDto }) {
  if (week.state.status === 'published' && week.state.changedSincePublish)
    return (
      <Badge tone="warning" icon={<AlertTriangle aria-hidden className="size-3" />}>
        Changed since publish
      </Badge>
    );
  if (week.state.status === 'published') return <Badge tone="success">Published</Badge>;
  return <Badge tone="neutral">Draft</Badge>;
}

function WarningMark({ chip }: { readonly chip: AssignmentDto }) {
  if (!chip.warnings || chip.warnings.length === 0) return null;
  const text = chip.warnings.map((warning) => warning.text).join(' ');
  return (
    <Tooltip content={text}>
      <span
        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-warning-text"
        data-testid="chip-warning"
      >
        <AlertTriangle aria-hidden className="size-3" />
        <span className="sr-only">{text}</span>
        <span aria-hidden>{chip.warnings.length}</span>
      </span>
    </Tooltip>
  );
}

/** One shift in the top section: name, time, how full, open slots to click or drop on. */
/** What a shift needs, from its area, its template and itself (each card once, each skill at the highest level). */
function shiftNeeds(shift: ShiftDto, needs: TargetNeedsDto | undefined): string[] {
  if (!needs) return [];
  const all = [
    ...(needs.needs[shift.id] ?? []),
    ...(shift.areaId ? (needs.needs[shift.areaId] ?? []) : []),
    ...(shift.templateId ? (needs.needs[shift.templateId] ?? []) : []),
  ];
  return [...new Set(all.map((need) => need.needs))];
}

function ShiftNeeds({
  shift,
  needs,
  canEdit,
}: {
  readonly shift: ShiftDto;
  readonly needs: TargetNeedsDto | undefined;
  readonly canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const labels = shiftNeeds(shift, needs);
  if (!needs || (labels.length === 0 && !canEdit)) return null;
  const inner = labels.length > 0 ? `Needs ${labels.join(', ')}` : 'Needs a card or skill?';
  if (!canEdit)
    return (
      <p
        className="mt-1 flex items-center gap-1 truncate text-fg-secondary"
        title={inner}
        data-testid="shift-needs"
      >
        <ShieldCheck aria-hidden className="size-3 shrink-0 text-icon" />
        {inner}
      </p>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'mt-1 flex w-full items-center gap-1 truncate rounded px-0.5 text-left hover:bg-hover focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-focus',
            labels.length > 0
              ? 'text-fg-secondary'
              : 'text-fg-muted opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100',
          )}
          title={inner}
          data-testid="shift-needs"
        >
          <ShieldCheck aria-hidden className="size-3 shrink-0 text-icon" />
          <span className="truncate">{inner}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3">
        <p className="mb-2 text-xs text-fg-secondary">
          From the area and template:{' '}
          {[
            ...(shift.areaId ? (needs.needs[shift.areaId] ?? []) : []),
            ...(shift.templateId ? (needs.needs[shift.templateId] ?? []) : []),
          ]
            .map((need) => need.needs)
            .join(', ') || 'nothing'}
          . Change those on Skills, What jobs need. Just this shift:
        </p>
        <NeedsChips
          target={{
            type: 'shift',
            id: shift.id,
            name: `the ${shift.templateName ?? ''} shift on ${formatDate(shift.workDate)}`,
          }}
          needs={needs.needs[shift.id] ?? []}
          lists={needs}
          canEdit
        />
      </PopoverContent>
    </Popover>
  );
}

function ShiftCard({
  shift,
  editable: canEdit,
  pickable,
  onAssign,
  busy,
  needs,
  canEditNeeds,
  today,
  unavailable,
  siteId,
  weekStart,
}: {
  readonly shift: ShiftDto;
  readonly editable: boolean;
  readonly pickable: readonly PersonOption[];
  readonly onAssign: (shiftId: string, personId: string) => void;
  readonly busy: boolean;
  readonly needs?: TargetNeedsDto;
  readonly canEditNeeds?: boolean;
  readonly today: string;
  readonly unavailable?: Readonly<Record<string, string>>;
  readonly siteId: string;
  readonly weekStart: string;
}) {
  // A day that is over is done: no remove, no add a spot, no picker. Its time cards are where changes go now.
  const past = shift.workDate < today;
  const editable = canEdit && !past;
  const { run, pending } = useRun();
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [picking, setPicking] = useState(false);
  const onIt = new Set(shift.assignments.map((chip) => chip.personId));
  // Free people first; anyone outside the hours they gave says why, so the builder is warned before the drop.
  const options = pickable
    .filter((person) => !onIt.has(person.value))
    .map((person) => ({ person, why: unavailable?.[person.value] ?? null }))
    .sort((a, b) => Number(a.why !== null) - Number(b.why !== null))
    .map(({ person, why }) => ({
      value: person.value,
      label: person.label,
      description: why ? `Not free: ${why}` : [person.number, person.areaName].filter(Boolean).join(' · '),
    }));
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    const personId = event.dataTransfer.getData('text/x-crew-person');
    if (personId && editable) onAssign(shift.id, personId);
  };
  return (
    <div
      data-testid="shift-card"
      data-shift-id={shift.id}
      onDragOver={
        editable
          ? (event) => {
              event.preventDefault();
              setOver(true);
            }
          : undefined
      }
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      data-past={past ? 'true' : undefined}
      className={cn(
        'group rounded-md border border-border-subtle p-1.5 text-xs',
        past ? 'bg-sunken' : 'bg-panel shadow-xs',
        over && 'border-primary ring-2 ring-primary/30',
        shift.status !== 'active' && 'opacity-60',
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <div className="min-w-0">
          <p className="truncate font-semibold text-fg">{shift.templateName ?? 'Shift'}</p>
          <p className="truncate text-fg-secondary tabular-nums">{shift.timeLabel}</p>
        </div>
        {editable ? (
          <IconButton
            label={`Remove the ${shift.templateName ?? ''} shift on ${formatDate(shift.workDate)}`}
            icon={<X aria-hidden />}
            size="xs"
            onClick={() => setRemoving(true)}
          />
        ) : null}
      </div>
      <p
        className={cn(
          'mt-1 tabular-nums',
          !past && shift.openSlots > 0 ? 'font-medium text-warning-text' : 'text-fg-muted',
        )}
        data-testid="shift-fill"
      >
        {fillLabel(shift.assignments.length, shift.headcount)}
        {shift.areaName ? ` · ${shift.areaName}` : ''}
      </p>
      {past ? (
        <Link
          href={routes.time(siteId, weekStart)}
          className="mt-1 inline-flex items-center gap-1 rounded px-0.5 text-fg-secondary hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-focus"
          data-testid="shift-done"
        >
          <CalendarCheck aria-hidden className="size-3" />
          Done. See time cards
        </Link>
      ) : null}
      {past ? null : (
        <ShiftNeeds
          shift={shift}
          needs={needs}
          canEdit={Boolean(canEditNeeds) && shift.status === 'active'}
        />
      )}
      {!past && shift.openSlots > 0 ? (
        <div className="mt-1 flex flex-wrap gap-1">
          {editable ? (
            <Popover open={picking} onOpenChange={setPicking}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-testid="open-slot"
                  disabled={busy}
                  className="rounded border border-dashed border-border-strong px-1.5 py-0.5 text-fg-secondary hover:border-primary hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {shift.openSlots} open
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-2">
                <Combobox
                  aria-label="Pick a person for this shift"
                  options={options}
                  value={null}
                  placeholder="Pick a person"
                  searchPlaceholder="Name or number"
                  emptyMessage="Nobody left to add."
                  onValueChange={(personId) => {
                    setPicking(false);
                    if (personId) onAssign(shift.id, personId);
                  }}
                />
              </PopoverContent>
            </Popover>
          ) : (
            <span
              className="rounded border border-dashed border-border-strong px-1.5 py-0.5 text-fg-secondary"
              data-testid="open-slot"
            >
              {shift.openSlots} open
            </span>
          )}
          {editable ? (
            <button
              type="button"
              className="rounded px-1 text-fg-muted hover:text-fg"
              disabled={pending !== null}
              data-testid="add-spot"
              onClick={() =>
                void run('grow', () =>
                  updateShiftAction({
                    shiftId: shift.id,
                    version: shift.version,
                    headcount: Math.min(200, shift.headcount + 1),
                  }),
                )
              }
            >
              Add a spot
            </button>
          ) : null}
        </div>
      ) : editable ? (
        <button
          type="button"
          className="mt-1 rounded px-1 text-fg-muted hover:text-fg"
          data-testid="add-spot"
          disabled={pending !== null}
          onClick={() =>
            void run('grow', () =>
              updateShiftAction({
                shiftId: shift.id,
                version: shift.version,
                headcount: Math.min(200, shift.headcount + 1),
              }),
            )
          }
        >
          Add a spot
        </button>
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        destructive
        title="Remove this shift?"
        description={
          shift.assignments.length > 0
            ? `${shift.assignments.length} ${shift.assignments.length === 1 ? 'person comes' : 'people come'} off it.`
            : 'Nobody is on it yet.'
        }
        confirmLabel="Remove shift"
        loading={pending === 'remove'}
        onConfirm={async () => {
          if (
            await run('remove', () => removeShiftAction({ shiftId: shift.id }), { success: 'Shift removed' })
          )
            setRemoving(false);
        }}
      />
    </div>
  );
}

function PersonChip({
  shift,
  chip,
  editable,
  today,
  weekStart,
}: {
  readonly shift: ShiftDto;
  readonly chip: AssignmentDto;
  readonly editable: boolean;
  readonly today: string;
  readonly weekStart: string;
}) {
  const router = useRouter();
  const [gone, setGone] = useState(false);
  const past = shift.workDate < today;
  // Optimistic (SPEC 6): the chip leaves at once, the save runs behind it, and Undo puts the person back.
  const takeOff = async () => {
    setGone(true);
    const result = await unassignPersonAction({ assignmentId: chip.id }).catch(() => null);
    if (!result || !result.ok) {
      setGone(false);
      toast.error(
        'That did not save',
        result && !result.ok ? result.error.message : 'Check your connection and try again.',
      );
      return;
    }
    router.refresh();
    toast.undo(`${chip.personName} is off this shift`, {
      description: `${shortDay(shift.workDate)}, ${shift.timeLabel}`,
      onUndo: async () => {
        const back = await assignPersonAction({
          shiftId: shift.id,
          personId: chip.personId,
          overrideReason: chip.overrideReason,
        });
        if (!back.ok) throw new Error(back.error.message);
        setGone(false);
        router.refresh();
      },
    });
  };
  if (gone) return null;
  if (past) {
    return (
      <Link
        href={routes.timePerson(chip.personId, weekStart)}
        className="flex items-center gap-1 rounded-md bg-sunken/60 px-1.5 py-1 text-xs text-fg-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        data-testid="person-chip"
        data-past="true"
        title={`${chip.personName}: open the time card`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            {shift.templateCode ?? shift.templateName ?? 'Shift'}
          </span>
          <span className="block truncate tabular-nums">{shift.timeLabel}</span>
        </span>
        <CalendarCheck aria-hidden className="size-3 shrink-0" />
        <span className="sr-only">Done. Open the time card</span>
      </Link>
    );
  }
  return (
    <div
      className="flex items-center gap-1 rounded-md bg-sunken px-1.5 py-1 text-xs"
      data-testid="person-chip"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-fg">
          {shift.templateCode ?? shift.templateName ?? 'Shift'}
        </span>
        <span className="block truncate text-fg-secondary tabular-nums">{shift.timeLabel}</span>
      </span>
      <WarningMark chip={chip} />
      {editable ? (
        <IconButton
          label={`Take ${chip.personName} off this shift`}
          icon={<X aria-hidden />}
          size="xs"
          onClick={() => void takeOff()}
        />
      ) : null}
    </div>
  );
}

function WeekNav({ week }: { readonly week: ScheduleWeekDto }) {
  const router = useRouter();
  const pathname = usePathname();
  const go = (patch: { site?: string; week?: string }) => {
    const next = new URLSearchParams({
      site: patch.site ?? week.site.id,
      week: patch.week ?? week.weekStart,
    });
    router.push(`${pathname}?${next.toString()}`);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {week.sites.length > 1 ? (
        <div className="w-48">
          <Select
            aria-label="Site"
            value={week.site.id}
            onValueChange={(site) => go({ site })}
            options={week.sites.map((site) => ({ value: site.id, label: `${site.name} (${site.code})` }))}
            data-testid="schedule-site"
          />
        </div>
      ) : (
        <span className="text-sm font-medium text-fg">{week.site.name}</span>
      )}
      <div className="flex items-center gap-1">
        <IconButton
          label="Week before"
          icon={<ChevronLeft aria-hidden />}
          onClick={() => go({ week: addDays(week.weekStart, -7) })}
        />
        <span
          className="min-w-40 text-center text-sm font-medium text-fg tabular-nums"
          data-testid="schedule-week"
        >
          Week of {formatDate(week.weekStart)}
        </span>
        <IconButton
          label="Week after"
          icon={<ChevronRight aria-hidden />}
          onClick={() => go({ week: addDays(week.weekStart, 7) })}
          data-testid="week-next"
        />
        <Button size="sm" variant="ghost" onClick={() => go({ week: week.today })}>
          This week
        </Button>
      </div>
      <StatusBadge week={week} />
    </div>
  );
}

export function ScheduleView({
  week,
  pickable,
  needs,
  canEditNeeds = false,
  gaps = null,
  fill = null,
  unavailable = {},
}: {
  readonly week: ScheduleWeekDto;
  readonly pickable: readonly PersonOption[];
  readonly needs?: TargetNeedsDto;
  readonly canEditNeeds?: boolean;
  readonly gaps?: readonly PlanGapDto[] | null;
  readonly fill?: { readonly date: string; readonly slots: number } | null;
  readonly unavailable?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}) {
  const { run, pending } = useRun();
  const [filling, setFilling] = useState<{ date: string; slots: number } | null>(fill);
  const router = useRouter();
  const pathname = usePathname();
  // Opened from the plan with ?fill=: the dialog is open now, so the address loses it (a reload does not ask again).
  useEffect(() => {
    if (fill)
      router.replace(
        `${pathname}?${new URLSearchParams({ site: week.site.id, week: week.weekStart }).toString()}`,
        { scroll: false },
      );
  }, [fill, pathname, router, week.site.id, week.weekStart]);
  const [crewOpen, setCrewOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [reason, setReason] = useState<ReasonAsk | null>(null);
  const editable = week.canEdit;

  const assign = async (shiftId: string, personId: string, overrideReason?: string) => {
    const result = await assignPersonAction({ shiftId, personId, overrideReason: overrideReason ?? null });
    if (!result.ok && result.error.fields?.overrideReason && !overrideReason) {
      setReason({ shiftId, personId, message: result.error.message });
      return;
    }
    await run('assign', async () => result, { failure: 'That person was not added' });
  };

  const groups = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string; shifts: ShiftDto[] }>();
    for (const shift of week.shifts) {
      const key = shift.templateId ?? OTHER;
      const entry = byKey.get(key) ?? {
        key,
        label: shift.templateId ? `${shift.templateName}` : 'Other shifts',
        shifts: [],
      };
      entry.shifts.push(shift);
      byKey.set(key, entry);
    }
    return [...byKey.values()];
  }, [week.shifts]);

  const chipsByPerson = useMemo(() => {
    const out = new Map<string, { shift: ShiftDto; chip: AssignmentDto }[]>();
    for (const shift of week.shifts)
      for (const chip of shift.assignments)
        out.set(chip.personId, [...(out.get(chip.personId) ?? []), { shift, chip }]);
    return out;
  }, [week.shifts]);

  const areas = useMemo(() => {
    const byArea = new Map<string, (typeof week.people)[number][]>();
    for (const person of week.people)
      byArea.set(person.areaName ?? 'No usual area', [
        ...(byArea.get(person.areaName ?? 'No usual area') ?? []),
        person,
      ]);
    return [...byArea.entries()];
  }, [week]);

  if (!week.visible) {
    return (
      <div className="flex flex-col gap-4">
        <WeekNav week={week} />
        <Panel>
          <Teach
            testId="schedule-not-published"
            icon={CalendarPlus}
            title="This week is not published yet"
            why="Your supervisor is still building it. You will see it here, and get a notice, once it is published."
          />
        </Panel>
      </div>
    );
  }

  const busy = pending !== null;
  const empty = week.shifts.length === 0;
  const isPublished = week.state.status === 'published';
  const openAhead = week.shifts
    .filter((shift) => shift.workDate >= week.today && shift.status === 'active')
    .reduce((sum, shift) => sum + shift.openSlots, 0);
  const fillOpen = () =>
    run('auto-fill', async () => {
      const result = await fillOpenSpotsAction({ siteId: week.site.id, weekStart: week.weekStart });
      if (result.ok) {
        const { filled, stillOpen } = result.data;
        if (filled === 0)
          toast.info(
            'Nobody free fits the open spots',
            'Everyone free is on time off, outside their hours, not cleared or at their weekly hours. Add people, or offer the spots to your crew.',
          );
        else
          toast.success(
            `${filled} ${filled === 1 ? 'spot' : 'spots'} filled`,
            stillOpen > 0
              ? `${stillOpen} still open: nobody free fits them.`
              : 'Every open spot from today on is filled.',
          );
      }
      return result;
    });

  return (
    <div className="flex flex-col gap-4" data-testid="schedule-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WeekNav week={week} />
        {editable ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<CalendarPlus aria-hidden />}
              loading={pending === 'templates'}
              disabled={week.templates.length === 0}
              onClick={() =>
                void run(
                  'templates',
                  () => addShiftsFromTemplatesAction({ siteId: week.site.id, weekStart: week.weekStart }),
                  { success: 'Shifts added from templates' },
                )
              }
              data-testid="add-from-templates"
            >
              Add from templates
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<UserPlus aria-hidden />}
              disabled={week.templates.length === 0}
              onClick={() => setCrewOpen(true)}
              data-testid="add-crew"
            >
              Add people
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setShiftOpen(true)}
            >
              Add a shift
            </Button>
            {!empty ? (
              <Tooltip
                content={
                  openAhead > 0
                    ? `Puts free people on the ${openAhead} open ${openAhead === 1 ? 'spot' : 'spots'} from today on. Only people with no warning: not on time off, inside their hours, cleared, under their weekly hours.`
                    : 'No open spots from today on.'
                }
              >
                <span>
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Sparkles aria-hidden />}
                    loading={pending === 'auto-fill'}
                    disabled={openAhead === 0}
                    onClick={() => void fillOpen()}
                    data-testid="fill-open-spots"
                  >
                    Fill open spots
                  </Button>
                </span>
              </Tooltip>
            ) : null}
            {empty ? (
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Copy aria-hidden />}
                loading={pending === 'copy'}
                onClick={() =>
                  void run(
                    'copy',
                    () => copyLastWeekAction({ siteId: week.site.id, weekStart: week.weekStart }),
                    { success: 'Last week copied' },
                  )
                }
                data-testid="copy-last-week"
              >
                Copy last week
              </Button>
            ) : null}
            {!empty && week.state.publishCount === 0 ? (
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={<Eraser aria-hidden />}
                onClick={() => setClearing(true)}
              >
                Clear the draft
              </Button>
            ) : null}
            {week.canPublish ? (
              <Button
                size="sm"
                leadingIcon={<Send aria-hidden />}
                disabled={(empty && !isPublished) || (isPublished && !week.state.changedSincePublish)}
                onClick={() => setPublishOpen(true)}
                data-testid="publish"
              >
                {isPublished ? (week.state.changedSincePublish ? 'Send changes' : 'Published') : 'Publish'}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {editable && week.templates.length === 0 ? (
        <Panel>
          <Teach
            testId="schedule-no-templates"
            icon={CalendarPlus}
            title="Add your shift templates first"
            why="Templates are your usual shifts, like First 6:00 AM to 2:30 PM. Then one click puts them on every day of the week."
          />
        </Panel>
      ) : null}

      {gaps && !empty ? (
        <PlanHeadline
          week={week}
          gaps={gaps}
          canFill={editable}
          onFill={(date, slots) => setFilling({ date, slots })}
        />
      ) : null}

      {empty ? (
        <Panel>
          <Teach
            testId="schedule-empty"
            icon={CalendarPlus}
            title={editable ? 'Nothing on this week yet' : 'No shifts this week'}
            why={
              editable
                ? 'Add shifts from your templates, or copy last week. Then add people and publish.'
                : 'There are no shifts at this site for this week.'
            }
          />
        </Panel>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-border-subtle bg-panel md:block">
            <table className="w-full min-w-[960px] border-collapse text-sm" data-testid="schedule-grid">
              <thead>
                <tr className="border-b border-border-subtle bg-sunken text-left text-xs text-fg-secondary">
                  <th scope="col" className="w-48 px-3 py-2 font-medium">
                    {editable ? 'Drag a person onto a shift' : 'Shifts and people'}
                  </th>
                  {week.dates.map((date) => (
                    <th
                      key={date}
                      scope="col"
                      className={cn('px-2 py-2 font-medium', date === week.today && 'text-fg')}
                    >
                      {shortDay(date)}
                      {date === week.today ? <span className="ml-1 text-primary-text">today</span> : null}
                    </th>
                  ))}
                  <th
                    scope="col"
                    className="sticky right-0 w-16 bg-sunken px-2 py-2 text-right font-medium shadow-[-1px_0_0_var(--border-subtle)]"
                  >
                    Hours
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <tr
                    key={group.key}
                    className="border-b border-border-subtle align-top"
                    data-testid="shift-row"
                  >
                    <th scope="row" className="px-3 py-2 text-left text-xs font-semibold text-fg">
                      {group.label}
                    </th>
                    {week.dates.map((date) => (
                      <td key={date} className="px-1.5 py-1.5">
                        <div className="flex flex-col gap-1">
                          {group.shifts
                            .filter((shift) => shift.workDate === date)
                            .map((shift) => (
                              <ShiftCard
                                key={shift.id}
                                shift={shift}
                                editable={editable}
                                pickable={pickable}
                                busy={busy}
                                needs={needs}
                                canEditNeeds={canEditNeeds}
                                today={week.today}
                                unavailable={unavailable[shift.id]}
                                siteId={week.site.id}
                                weekStart={week.weekStart}
                                onAssign={(shiftId, personId) => void assign(shiftId, personId)}
                              />
                            ))}
                        </div>
                      </td>
                    ))}
                    <td />
                  </tr>
                ))}
                {areas.map(([area, rows]) => (
                  <AreaRows
                    key={area}
                    area={area}
                    rows={rows}
                    dates={week.dates}
                    chipsByPerson={chipsByPerson}
                    editable={editable}
                    out={week.out}
                    today={week.today}
                    weekStart={week.weekStart}
                  />
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border-subtle bg-sunken text-xs text-fg-secondary">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    Each day
                  </th>
                  {week.days.map((day) => (
                    <td key={day.date} className="px-2 py-2 tabular-nums" data-testid="day-total">
                      <span className="block text-fg">{hoursLabel(day.minutes)} h</span>
                      <span className="block">
                        {day.people} {day.people === 1 ? 'person' : 'people'}
                      </span>
                      {day.openSlots > 0 ? (
                        <span
                          className={cn('block', day.date >= week.today && 'font-medium text-warning-text')}
                        >
                          {day.openSlots} open
                        </span>
                      ) : null}
                    </td>
                  ))}
                  <td className="sticky right-0 bg-sunken px-2 py-2 text-right tabular-nums text-fg shadow-[-1px_0_0_var(--border-subtle)]">
                    {hoursLabel(week.days.reduce((sum, day) => sum + day.minutes, 0))}
                  </td>
                </tr>
                {gaps ? (
                  <tr
                    className="border-t border-border-subtle text-xs text-fg-secondary"
                    data-testid="plan-row"
                  >
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      <Link href={routes.plan(week.site.id)} className="text-fg-link hover:underline">
                        Labor plan
                      </Link>
                    </th>
                    {week.dates.map((date) => (
                      <td
                        key={date}
                        className="px-2 py-2 align-top tabular-nums"
                        data-testid="plan-gap"
                        data-date={date}
                      >
                        <PlanGapCell
                          gap={gaps.find((entry) => entry.date === date)}
                          canFill={editable && date >= week.today}
                          onFill={(slots) => setFilling({ date, slots })}
                        />
                      </td>
                    ))}
                    <td />
                  </tr>
                ) : null}
              </tfoot>
            </table>
          </div>
          <DayList
            week={week}
            gaps={gaps}
            canFill={editable}
            onFill={(date, slots) => setFilling({ date, slots })}
          />
        </>
      )}

      {editable ? (
        <>
          <AddCrewDialog
            key={`crew-${week.site.id}-${week.weekStart}`}
            open={crewOpen}
            onOpenChange={setCrewOpen}
            week={week}
            pickable={pickable}
          />
          <AddShiftDialog
            key={`shift-${week.site.id}-${week.weekStart}`}
            open={shiftOpen}
            onOpenChange={setShiftOpen}
            week={week}
          />
          <PublishDialog
            key={`publish-${week.site.id}-${week.weekStart}-${week.state.version}`}
            open={publishOpen}
            onOpenChange={setPublishOpen}
            week={week}
          />
          <ReasonDialog
            ask={reason}
            onClose={() => setReason(null)}
            onSubmit={async (text) => {
              const ask = reason;
              setReason(null);
              if (ask) await assign(ask.shiftId, ask.personId, text);
            }}
          />
          {filling ? (
            <FillGapDialog
              key={`${filling.date}-${filling.slots}`}
              open
              onOpenChange={(open) => (open ? null : setFilling(null))}
              week={week}
              date={filling.date}
              slots={filling.slots}
              needed={gaps?.find((entry) => entry.date === filling.date)?.peopleNeeded ?? null}
              scheduled={gaps?.find((entry) => entry.date === filling.date)?.scheduled ?? null}
            />
          ) : null}
          <ConfirmDialog
            open={clearing}
            onOpenChange={setClearing}
            destructive
            title="Clear this draft week?"
            description="Every shift and every person on them comes off this week. Nobody has seen it yet."
            confirmLabel="Clear the draft"
            loading={pending === 'clear'}
            onConfirm={async () => {
              if (
                await run(
                  'clear',
                  () => clearDraftAction({ siteId: week.site.id, weekStart: week.weekStart }),
                  { success: 'Draft cleared' },
                )
              )
                setClearing(false);
            }}
          />
        </>
      ) : null}
    </div>
  );
}

function AreaRows({
  area,
  rows,
  dates,
  chipsByPerson,
  editable,
  out,
  today,
  weekStart,
}: {
  readonly today: string;
  readonly weekStart: string;
  readonly area: string;
  readonly rows: ScheduleWeekDto['people'];
  readonly dates: readonly string[];
  readonly chipsByPerson: Map<string, { shift: ShiftDto; chip: AssignmentDto }[]>;
  readonly editable: boolean;
  readonly out?: ScheduleWeekDto['out'];
}) {
  return (
    <>
      <tr className="border-b border-border-subtle bg-sunken/60">
        <th
          scope="colgroup"
          colSpan={dates.length + 2}
          className="px-3 py-1.5 text-left text-xs font-semibold text-fg-secondary"
        >
          <Users aria-hidden className="mr-1 inline size-3.5" />
          {area}
        </th>
      </tr>
      {rows.map((person) => {
        const chips = chipsByPerson.get(person.id) ?? [];
        return (
          <tr key={person.id} className="border-b border-border-subtle align-top" data-testid="person-row">
            <th scope="row" className="px-3 py-1.5 text-left font-normal">
              <span
                draggable={editable}
                onDragStart={(event) => {
                  event.dataTransfer.setData('text/x-crew-person', person.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                className={cn(
                  'block rounded px-1 py-0.5',
                  editable && 'cursor-grab hover:bg-hover active:cursor-grabbing',
                )}
                title={editable ? 'Drag onto a shift above' : undefined}
                data-testid="person-handle"
                data-person-id={person.id}
              >
                <span className="block truncate text-sm text-fg">{person.name}</span>
                <span className="block text-xs text-fg-muted">{person.number}</span>
              </span>
            </th>
            {dates.map((date) => (
              <td key={date} className="px-1.5 py-1.5">
                <div className="flex flex-col gap-1">
                  {out?.[person.id]?.[date] ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-md border border-dashed border-border-default bg-sunken px-1.5 py-0.5 text-xs font-medium text-fg-secondary"
                      data-testid="grid-out"
                      title={`Approved time off: ${out[person.id]![date]}`}
                    >
                      <CalendarOff aria-hidden className="size-3" />
                      {out[person.id]![date]}
                    </span>
                  ) : null}
                  {chips
                    .filter((entry) => entry.shift.workDate === date)
                    .map((entry) => (
                      <PersonChip
                        key={entry.chip.id}
                        shift={entry.shift}
                        chip={entry.chip}
                        editable={editable}
                        today={today}
                        weekStart={weekStart}
                      />
                    ))}
                </div>
              </td>
            ))}
            <td className="sticky right-0 bg-panel px-2 py-1.5 text-right text-xs tabular-nums text-fg-secondary shadow-[-1px_0_0_var(--border-subtle)]">
              {person.minutes > 0 ? hoursLabel(person.minutes) : ''}
            </td>
          </tr>
        );
      })}
    </>
  );
}

/** The plan's people needed and gap for one day, under the grid (people short in red words, never color only). */
function PlanGapCell({
  gap,
  canFill,
  onFill,
}: {
  readonly gap: PlanGapDto | undefined;
  readonly canFill: boolean;
  readonly onFill: (slots: number) => void;
}) {
  if (!gap || !gap.hasWork) return <span className="text-fg-muted">No work planned</span>;
  if (gap.peopleNeeded === null) return <span className="text-fg-muted">No default shift</span>;
  const short = (gap.gap ?? 0) > 0;
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-fg">{gap.peopleNeeded} needed</span>
      <span className="text-fg-muted">
        {hoursLabel(Math.round((gap.hoursNeeded100 * 60) / 100))} h planned
      </span>
      <span
        className={cn(
          'font-medium',
          short ? 'text-danger-text' : (gap.gap ?? 0) < 0 ? 'text-info-text' : 'text-success-text',
        )}
        data-testid="plan-gap-words"
      >
        {short ? `${gap.gap} short` : (gap.gap ?? 0) < 0 ? `${-(gap.gap ?? 0)} extra` : 'On plan'}
      </span>
      {short && canFill ? (
        <button
          type="button"
          className="self-start rounded px-1 text-left font-medium text-fg-link hover:underline focus-visible:outline-2 focus-visible:outline-focus"
          onClick={() => onFill(gap.gap ?? 1)}
          data-testid="plan-fill"
        >
          Fill the gap
        </button>
      ) : null}
    </span>
  );
}

/** Below 768 px: the week as a list of days. */
function DayList({
  week,
  gaps = null,
  canFill = false,
  onFill,
}: {
  readonly week: ScheduleWeekDto;
  readonly gaps?: readonly PlanGapDto[] | null;
  readonly canFill?: boolean;
  readonly onFill?: (date: string, slots: number) => void;
}) {
  return (
    <div className="flex flex-col gap-3 md:hidden" data-testid="schedule-day-list">
      {week.dates.map((date) => {
        const today = week.shifts.filter((shift) => shift.workDate === date);
        const outToday = week.people.filter((person) => week.out[person.id]?.[date]);
        return (
          <Panel key={date} title={shortDay(date)}>
            {outToday.length > 0 ? (
              <p
                className="mb-2 flex flex-wrap items-center gap-1 text-xs text-fg-secondary"
                data-testid="day-out"
              >
                <CalendarOff aria-hidden className="size-3.5" />
                Out: {outToday.map((person) => `${person.name} (${week.out[person.id]![date]})`).join(', ')}
              </p>
            ) : null}
            {gaps
              ? (() => {
                  const gap = gaps.find((entry) => entry.date === date);
                  if (!gap?.hasWork || gap.peopleNeeded === null) return null;
                  const short = (gap.gap ?? 0) > 0;
                  return (
                    <p
                      className="mb-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary"
                      data-testid="day-plan"
                    >
                      Plan: {gap.peopleNeeded} needed,{' '}
                      <span className={cn('font-medium', short ? 'text-danger-text' : 'text-fg')}>
                        {short
                          ? `${gap.gap} short`
                          : (gap.gap ?? 0) < 0
                            ? `${-(gap.gap ?? 0)} extra`
                            : 'on plan'}
                      </span>
                      {short && canFill && date >= week.today && onFill ? (
                        <button
                          type="button"
                          className="font-medium text-fg-link hover:underline"
                          onClick={() => onFill(date, gap.gap ?? 1)}
                        >
                          Fill the gap
                        </button>
                      ) : null}
                    </p>
                  );
                })()
              : null}
            {today.length === 0 ? (
              <p className="text-sm text-fg-muted">No shifts.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {today.map((shift) => (
                  <li key={shift.id} className="rounded-md border border-border-subtle p-2 text-sm">
                    <p className="font-medium text-fg">
                      {shift.templateName ?? 'Shift'} ·{' '}
                      <span className="tabular-nums">{shift.timeLabel}</span>
                    </p>
                    <p className="text-xs text-fg-muted">
                      {fillLabel(shift.assignments.length, shift.headcount)}
                      {shift.workDate < week.today ? '. Done' : ''}
                    </p>
                    {shift.assignments.length > 0 ? (
                      <p className="mt-1 text-xs text-fg-secondary">
                        {shift.assignments.map((chip) => chip.personName).join(', ')}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        );
      })}
    </div>
  );
}

/**
 * The plan in one line over the grid: the short days from today on, each one a button to fill it,
 * and the week's scheduled hours against the plan's hours (with the temp cost for pay roles).
 */
function PlanHeadline({
  week,
  gaps,
  canFill,
  onFill,
}: {
  readonly week: ScheduleWeekDto;
  readonly gaps: readonly PlanGapDto[];
  readonly canFill: boolean;
  readonly onFill: (date: string, slots: number) => void;
}) {
  const summary = summarizeWeekPlan(
    gaps,
    Object.fromEntries(week.days.map((day) => [day.date, day.minutes])),
    week.today,
  );
  if (summary.planHours100 === 0) return null;
  const short = summary.shortDays.length > 0;
  const scheduledHours = hoursLabel(summary.scheduledMinutes);
  const planHours = hoursLabel(Math.round((summary.planHours100 * 60) / 100));
  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between',
        short ? 'border-warning/40 bg-warning-subtle' : 'border-border-subtle bg-panel',
      )}
      data-testid="plan-headline"
      role="status"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className={cn('font-semibold', short ? 'text-warning-text' : 'text-success-text')}>
          {short
            ? `${summary.peopleShort} ${summary.peopleShort === 1 ? 'person' : 'people'} short of the labor plan this week`
            : 'The schedule covers the labor plan from today on'}
        </p>
        <p className="text-fg-secondary tabular-nums" data-testid="plan-hours">
          {scheduledHours} h scheduled against {planHours} h the plan needs on days with work
          {summary.tempCostCents !== null && summary.tempCostCents > 0
            ? `. Temps to cover the gap: about ${formatCents(summary.tempCostCents)}`
            : ''}
          .
        </p>
      </div>
      {short ? (
        <ul className="flex flex-wrap gap-1.5">
          {summary.shortDays.map((day) => (
            <li key={day.date}>
              {canFill ? (
                <button
                  type="button"
                  onClick={() => onFill(day.date, day.short)}
                  className="rounded-md border border-warning/40 bg-panel px-2 py-1 text-xs font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                  data-testid="plan-short-day"
                  title={`Plan needs ${day.needed}, ${day.scheduled} scheduled`}
                >
                  {shortDay(day.date)}: {day.short} short. Fill
                </button>
              ) : (
                <span
                  className="rounded-md border border-warning/40 bg-panel px-2 py-1 text-xs font-medium text-fg"
                  data-testid="plan-short-day"
                >
                  {shortDay(day.date)}: {day.short} short
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

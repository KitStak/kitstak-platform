'use client';
/**
 * `/plan` (docs/crew/SPEC.md 6.1): the next 14 days for one site. Each day card says in words whether the
 * site is people short or extra; a day opens its work (source, units, pace and where it came from, setup,
 * direct hours), time not on a job and "How we got this". Fill the gap opens the schedule on that day with
 * the open slots ready. Below: plan against actual for the last 7 days, new work coming, and how the plan
 * counts (the default shift, time not on a job, the temp rate for pay readers).
 */
import { useShell } from '@/features/shell/shell-context';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  CalendarPlus,
  CheckCircle2,
  CircleDashed,
  Gauge,
  Info,
  Megaphone,
  Pencil,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tooltip,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { removePlanInputAction, removeSignalAction, savePlanDayAction } from '@/server/actions/plan';
import type { PlanPageDto } from '@/server/domain/plan';
import type { PlanDayDto, PlanInputDto } from '@/server/domain/plan-core';
import { formatDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import {
  gapWords,
  hours100Text,
  pickPace,
  PACE_SOURCE_WORDS,
  type GapState,
  type PlanActivity,
} from '@/lib/plan';
import { shortDay } from '@/lib/notices';
import { routes } from '@/lib/routes';
import { useRun } from '@/features/people/bits';
import { IndirectDialog, InputDialog, SignalDialog, TempRateDialog, type SignalEdit } from './plan-dialogs';

const STATE: Readonly<
  Record<
    GapState,
    {
      readonly tone: 'danger' | 'info' | 'success' | 'neutral' | 'warning';
      readonly icon: typeof AlertTriangle;
      readonly ring: string;
    }
  >
> = {
  short: { tone: 'danger', icon: AlertTriangle, ring: 'border-danger bg-danger-subtle/50' },
  extra: { tone: 'info', icon: ArrowDownCircle, ring: 'border-border-subtle' },
  even: { tone: 'success', icon: CheckCircle2, ring: 'border-border-subtle' },
  no_work: { tone: 'neutral', icon: CircleDashed, ring: 'border-dashed border-border-default' },
  no_shift: { tone: 'warning', icon: AlertTriangle, ring: 'border-border-subtle' },
};

/** Where a row came from, when it was not typed here. */
const SOURCE_WORDS: Readonly<Record<string, string>> = {
  csv: 'from a file',
  projects: 'from Projects',
  wms: 'from WMS',
  pulse: 'from Pulse',
  crm: 'from CRM',
};

function stateWords(day: PlanDayDto): string {
  if (day.state === 'no_work') return 'No work planned';
  if (day.state === 'no_shift') return 'Pick a default shift';
  return gapWords(day.calc.gap);
}

/** "8 scheduled", "8 in the draft", "30 scheduled, plus 2 in the draft". */
function scheduledWords(day: PlanDayDto): string {
  if (day.scheduledFromDraft) return `${day.scheduled} in the draft`;
  return `${day.scheduled} scheduled${day.draftExtra > 0 ? `, plus ${day.draftExtra} in the draft` : ''}`;
}

function DayCard({
  day,
  selected,
  onPick,
  today,
  pay,
}: {
  readonly day: PlanDayDto;
  readonly selected: boolean;
  readonly onPick: () => void;
  readonly today: string;
  readonly pay: boolean;
}) {
  const look = STATE[day.state];
  const Icon = look.icon;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={selected}
      aria-label={`${shortDay(day.date)}: ${stateWords(day)}${day.hasWork && day.calc.peopleNeeded !== null ? `, ${day.calc.peopleNeeded} needed, ${scheduledWords(day)}` : ''}`}
      data-testid="plan-day"
      data-date={day.date}
      data-state={day.state}
      className={cn(
        'flex min-h-32 flex-col gap-1.5 rounded-xl border bg-panel p-3 text-left shadow-xs transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        look.ring,
        selected && 'ring-2 ring-primary',
      )}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-fg">{shortDay(day.date)}</span>
        {day.date === today ? <span className="text-xs font-medium text-primary-text">today</span> : null}
      </span>
      <span>
        <Badge tone={look.tone} icon={<Icon aria-hidden className="size-3" />}>
          <span data-testid="plan-day-gap">{stateWords(day)}</span>
        </Badge>
      </span>
      {day.hasWork && day.calc.peopleNeeded !== null ? (
        <span className="text-xs text-fg-secondary tabular-nums">
          <span className="text-base font-semibold text-fg">{day.calc.peopleNeeded}</span> needed ·{' '}
          {scheduledWords(day)}
        </span>
      ) : (
        <span className="text-xs text-fg-muted tabular-nums">{scheduledWords(day)}</span>
      )}
      {day.hasWork ? (
        <span className="text-xs text-fg-muted tabular-nums">
          {hours100Text(day.calc.hoursNeeded100)} hours needed
        </span>
      ) : null}
      {pay && day.tempCostCents !== null ? (
        <span className="text-xs font-medium text-fg-secondary tabular-nums" data-testid="plan-day-cost">
          Temps about {formatCents(day.tempCostCents)}
        </span>
      ) : null}
      {day.calc.missingPace.length > 0 ? (
        <span className="text-xs font-medium text-warning-text">
          {day.calc.missingPace.length} without a pace
        </span>
      ) : null}
    </button>
  );
}

function fillHref(data: PlanPageDto, day: PlanDayDto): string {
  const params = new URLSearchParams({
    site: data.site.id,
    week: day.date,
    fill: day.date,
    slots: String(Math.max(1, day.calc.gap ?? 1)),
  });
  return `${routes.schedule()}?${params.toString()}`;
}

function InputRows({
  day,
  canManage,
  onEdit,
}: {
  readonly day: PlanDayDto;
  readonly canManage: boolean;
  readonly onEdit: (input: PlanInputDto) => void;
}) {
  const { run, pending } = useRun();
  const [removing, setRemoving] = useState<PlanInputDto | null>(null);
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Work</TableHeaderCell>
              <TableHeaderCell numeric>How many</TableHeaderCell>
              <TableHeaderCell>Target pace</TableHeaderCell>
              <TableHeaderCell numeric>Setup</TableHeaderCell>
              <TableHeaderCell numeric>Work hours</TableHeaderCell>
              {canManage ? <TableHeaderCell className="w-20">{''}</TableHeaderCell> : null}
            </TableRow>
          </TableHead>
          <TableBody>
            {day.inputs.map((input) => (
              <TableRow key={input.id} data-testid="plan-input">
                <TableCell>
                  <span className="block font-medium text-fg">{input.label}</span>
                  <span className="block text-xs text-fg-muted">
                    {input.activityLabel}
                    {SOURCE_WORDS[input.source] ? ` · ${SOURCE_WORDS[input.source]}` : ''}
                  </span>
                </TableCell>
                <TableCell numeric>
                  {input.unitsText} <span className="text-fg-muted">{input.unitLabel}</span>
                </TableCell>
                <TableCell>
                  {input.pace ? (
                    <span>
                      <span className="tabular-nums">{Number(input.pace)}</span> an hour
                      <span className="block text-xs text-fg-muted">
                        {PACE_SOURCE_WORDS[input.paceSource]}
                        {input.paceSince ? `, since ${formatDate(input.paceSince)}` : ''}
                      </span>
                    </span>
                  ) : (
                    <Link
                      href={routes.planPaces()}
                      className="inline-flex items-center gap-1 text-sm font-medium text-warning-text hover:underline"
                      data-testid="add-pace-link"
                    >
                      <Gauge aria-hidden className="size-3.5" />
                      Add a target pace
                    </Link>
                  )}
                </TableCell>
                <TableCell numeric>
                  {Number(input.setupHours) > 0
                    ? hours100Text(Math.round(Number(input.setupHours) * 100))
                    : ''}
                </TableCell>
                <TableCell numeric>
                  {input.directHours100 === null ? (
                    <span className="text-xs text-fg-muted">Left out</span>
                  ) : (
                    hours100Text(input.directHours100)
                  )}
                </TableCell>
                {canManage ? (
                  <TableCell>
                    {!input.readOnly ? (
                      <span className="flex justify-end gap-1">
                        <IconButton
                          label={`Change ${input.label}`}
                          icon={<Pencil aria-hidden />}
                          size="xs"
                          onClick={() => onEdit(input)}
                        />
                        <IconButton
                          label={`Remove ${input.label}`}
                          icon={<Trash2 aria-hidden />}
                          size="xs"
                          onClick={() => setRemoving(input)}
                        />
                      </span>
                    ) : null}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-2 md:hidden">
        {day.inputs.map((input) => (
          <li
            key={input.id}
            className="rounded-lg border border-border-subtle p-3"
            data-testid="plan-input-card"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block font-medium text-fg">{input.label}</span>
                <span className="block text-xs text-fg-muted">
                  {input.unitsText} {input.unitLabel} · {input.activityLabel}
                </span>
              </span>
              {canManage && !input.readOnly ? (
                <span className="flex shrink-0 gap-1">
                  <IconButton
                    label={`Change ${input.label}`}
                    icon={<Pencil aria-hidden />}
                    size="xs"
                    onClick={() => onEdit(input)}
                  />
                  <IconButton
                    label={`Remove ${input.label}`}
                    icon={<Trash2 aria-hidden />}
                    size="xs"
                    onClick={() => setRemoving(input)}
                  />
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-fg-secondary tabular-nums">
              {input.pace ? (
                `${Number(input.pace)} an hour (${PACE_SOURCE_WORDS[input.paceSource].toLowerCase()}), ${input.directHours100 === null ? '' : hours100Text(input.directHours100)} work hours`
              ) : (
                <Link href={routes.planPaces()} className="font-medium text-warning-text hover:underline">
                  Add a target pace
                </Link>
              )}
              {Number(input.setupHours) > 0
                ? `, ${hours100Text(Math.round(Number(input.setupHours) * 100))} setup`
                : ''}
            </p>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? null : setRemoving(null))}
        destructive
        title="Take this work off the plan?"
        description={
          removing
            ? `${removing.label} comes off ${formatDate(day.date)}. The day's hours and people go down.`
            : ''
        }
        confirmLabel="Take it off"
        loading={pending === 'remove'}
        onConfirm={async () => {
          if (
            removing &&
            (await run('remove', () => removePlanInputAction({ inputId: removing.id }), {
              success: 'Work taken off the plan',
            }))
          )
            setRemoving(null);
        }}
      />
    </>
  );
}

function IndirectEditor({ data, day }: { readonly data: PlanPageDto; readonly day: PlanDayDto }) {
  const { run, pending, fields } = useRun();
  const [hours, setHours] = useState(day.indirectTyped ? String(Number(day.indirectTyped)) : '');
  const from =
    day.calc.indirectFrom === 'typed' ? 'typed for this day' : `${data.indirectBp / 100}% of the work hours`;
  if (!data.can.manage) {
    return (
      <p className="text-sm text-fg-secondary">
        Time not on a job:{' '}
        <span className="font-medium text-fg tabular-nums">
          {hours100Text(day.calc.indirectHours100)} hours
        </span>{' '}
        ({from}).
      </p>
    );
  }
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          'indirect',
          () =>
            savePlanDayAction({
              siteId: data.site.id,
              workDate: day.date,
              indirectHours: hours.trim() === '' ? null : hours,
              note: day.note,
            }),
          { success: hours.trim() === '' ? 'Back to the percent' : 'Time not on a job saved' },
        );
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-fg-secondary">
        Time not on a job, hours
        <Input
          className="w-28"
          aria-label="Time not on a job, hours for this day"
          inputMode="decimal"
          value={hours}
          onChange={(event) => setHours(event.target.value)}
          placeholder={hours100Text(day.calc.indirectFrom === 'percent' ? day.calc.indirectHours100 : 0)}
          aria-invalid={Boolean(fields.indirectHours)}
          data-testid="indirect-hours"
        />
      </label>
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={pending === 'indirect'}
        data-testid="indirect-save-day"
      >
        Save
      </Button>
      <span className="pb-1.5 text-xs text-fg-muted">
        {fields.indirectHours ??
          `Now ${hours100Text(day.calc.indirectHours100)} hours, ${from}. Leave empty to use the percent.`}
      </span>
    </form>
  );
}

function DayDetail({
  data,
  day,
  onAdd,
  onEdit,
}: {
  readonly data: PlanPageDto;
  readonly day: PlanDayDto;
  readonly onAdd: () => void;
  readonly onEdit: (input: PlanInputDto) => void;
}) {
  const short = (day.calc.gap ?? 0) > 0 && day.hasWork;
  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-2">
          {formatDate(day.date)}
          <Badge tone={STATE[day.state].tone}>{stateWords(day)}</Badge>
        </span>
      }
      action={
        <span className="flex flex-wrap gap-2">
          {data.can.manage ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Plus aria-hidden />}
              onClick={onAdd}
              data-testid="plan-add-work"
            >
              Add work
            </Button>
          ) : null}
          {short && data.can.fill ? (
            <ButtonLink
              href={fillHref(data, day)}
              size="sm"
              icon={<UserPlus aria-hidden className="size-4" />}
              testId="plan-fill-gap"
            >
              Fill the gap
            </ButtonLink>
          ) : null}
        </span>
      }
    >
      <div className="flex flex-col gap-4 scroll-mt-20" id="plan-day-detail" data-testid="plan-day-detail">
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ['Hours needed', day.hasWork ? hours100Text(day.calc.hoursNeeded100) : '0.00'],
            ['People needed', day.calc.peopleNeeded === null ? 'No shift' : String(day.calc.peopleNeeded)],
            [day.scheduledFromDraft ? 'In the draft' : 'Scheduled', String(day.scheduled)],
            [
              data.can.pay ? 'Temp cost' : 'Gap',
              data.can.pay
                ? day.tempCostCents !== null
                  ? formatCents(day.tempCostCents)
                  : 'None'
                : stateWords(day),
            ],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg bg-sunken px-3 py-2">
              <dt className="text-xs text-fg-secondary">{label}</dt>
              <dd
                className="text-lg font-semibold text-fg tabular-nums"
                data-testid={`plan-stat-${label.toLowerCase().replace(/\s+/g, '-')}`}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div
          className="flex gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm text-fg-secondary"
          data-testid="plan-explain"
        >
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-icon" />
          <p>
            <span className="font-medium text-fg">How we got this. </span>
            {day.explain}
            {day.scheduledFromDraft
              ? ' This week is not published yet, so the count comes from its draft.'
              : ''}
            {day.draftExtra > 0
              ? ` ${day.draftExtra} more ${day.draftExtra === 1 ? 'person is' : 'people are'} in changes not sent yet.`
              : ''}
            {data.can.pay && day.tempCostCents !== null && data.tempRate
              ? ` Temps at ${formatCents(data.tempRate.cents)} an hour (${data.tempRate.className}, the Crew wage only, not the real cost).`
              : ''}
            {data.can.pay &&
            day.tempCostCents !== null &&
            data.tempRate &&
            data.loadedRate &&
            data.tempRate.cents > 0
              ? ` With the agency fee, Pulse says an hour really costs ${formatCents(data.loadedRate.cents)}, so about ${formatCents(Math.round((day.tempCostCents * data.loadedRate.cents) / data.tempRate.cents))}.`
              : ''}
          </p>
        </div>
        {day.calc.missingPace.length > 0 ? (
          <p
            className="flex items-start gap-2 rounded-lg border border-warning bg-warning-subtle px-3 py-2 text-sm text-warning-text"
            data-testid="plan-missing-pace"
          >
            <Gauge aria-hidden className="mt-0.5 size-4 shrink-0" />
            {day.calc.missingPace.length === 1 ? '1 row has' : `${day.calc.missingPace.length} rows have`} no
            target pace, so {day.calc.missingPace.length === 1 ? 'it is' : 'they are'} left out of the hours.
            Add a pace and the plan counts {day.calc.missingPace.length === 1 ? 'it' : 'them'}.
          </p>
        ) : null}
        {day.inputs.length === 0 ? (
          <Teach
            size="sm"
            icon={CalendarPlus}
            title="No work planned for this day"
            why="Add what the floor will do: kits to build, cartons to receive, lines to pick. Crew turns the work into hours with the target pace, then into people."
            actions={
              data.can.manage ? (
                <Button size="sm" leadingIcon={<Plus aria-hidden />} onClick={onAdd}>
                  Add work
                </Button>
              ) : null
            }
          />
        ) : (
          <InputRows day={day} canManage={data.can.manage} onEdit={onEdit} />
        )}
        <IndirectEditor key={`${day.date}-${day.indirectTyped ?? ''}`} data={data} day={day} />
      </div>
    </Panel>
  );
}

function PastPanel({ data }: { readonly data: PlanPageDto }) {
  if (data.past.length === 0) return null;
  return (
    <Panel title="Plan against actual, last 7 days">
      <p className="mb-3 text-sm text-fg-secondary">
        What the plan said each morning against the hours people really worked. A big miss means a pace or a
        setup time needs a look.
      </p>
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell>Day</TableHeaderCell>
            <TableHeaderCell numeric>Planned hours</TableHeaderCell>
            <TableHeaderCell numeric>Worked hours</TableHeaderCell>
            <TableHeaderCell numeric>Difference</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {data.past.map((row) => {
            const diff = row.workedHours100 - row.plannedHours100;
            const share = row.plannedHours100 > 0 ? Math.abs(diff) / row.plannedHours100 : 0;
            return (
              <TableRow key={row.date} data-testid="plan-actual-row">
                <TableCell>
                  {shortDay(row.date)}
                  {row.fromSnapshot ? null : (
                    <Tooltip content="No morning snapshot for this day, so this is the plan as it reads now.">
                      <span className="ml-1 text-xs text-fg-muted">plan now</span>
                    </Tooltip>
                  )}
                </TableCell>
                <TableCell numeric>{hours100Text(row.plannedHours100)}</TableCell>
                <TableCell numeric>{hours100Text(row.workedHours100)}</TableCell>
                <TableCell numeric>
                  <span className={cn(share > 0.1 ? 'font-medium text-warning-text' : 'text-fg-secondary')}>
                    {diff === 0
                      ? 'Even'
                      : `${diff > 0 ? 'Over by' : 'Under by'} ${hours100Text(Math.abs(diff))}`}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Panel>
  );
}

function SignalsPanel({ data }: { readonly data: PlanPageDto }) {
  const { modules } = useShell();
  const { run, pending } = useRun();
  const [editing, setEditing] = useState<SignalEdit | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<SignalEdit | null>(null);
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Megaphone aria-hidden className="size-4 text-icon" />
          New work coming
        </span>
      }
      action={
        data.can.manage ? (
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Plus aria-hidden />}
            onClick={() => setAdding(true)}
            data-testid="signal-add"
          >
            Add new work
          </Button>
        ) : null
      }
    >
      {data.signals.length === 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="signals-empty">
          {modules.crm
            ? 'Nothing on the way yet. When a deal is won in CRM it shows here with its start date. You can also add new work by hand, so hiring starts before the first day.'
            : 'Nothing on the way yet. Add new work by hand, so hiring starts before the first day.'}
        </p>
      ) : (
        <div className="flex flex-col gap-3" data-testid="signals">
          <ul className="flex flex-col gap-1">
            {data.signalMonths.map((month) => (
              <li key={month.month} className="flex items-start gap-2 text-sm font-medium text-fg">
                <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-icon" />
                {month.sentence}
              </li>
            ))}
          </ul>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
            {data.signals.map((signal) => (
              <li
                key={signal.id}
                className="flex flex-wrap items-center gap-3 px-3 py-2"
                data-testid="signal"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{signal.title}</span>
                  <span className="block text-xs text-fg-secondary">
                    Starts {formatDate(signal.startDate)}
                    {signal.siteName ? ` · ${signal.siteName}` : ''}
                    {signal.fromCrm ? ' · won deal in CRM' : ''}
                  </span>
                </span>
                <span className="text-sm tabular-nums text-fg">
                  {signal.peoplePerDay ? (
                    `${Number(signal.peoplePerDay)} more a day`
                  ) : (
                    <span className="text-warning-text">People per day not typed</span>
                  )}
                </span>
                {data.can.manage && !signal.readOnly ? (
                  <span className="flex gap-1">
                    <IconButton
                      label={`Change ${signal.title}`}
                      icon={<Pencil aria-hidden />}
                      size="xs"
                      onClick={() => setEditing(signal)}
                    />
                    {signal.fromCrm ? null : (
                      <IconButton
                        label={`Remove ${signal.title}`}
                        icon={<Trash2 aria-hidden />}
                        size="xs"
                        onClick={() => setRemoving(signal)}
                      />
                    )}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {adding || editing ? (
        <SignalDialog
          open
          onOpenChange={(open) => (open ? null : (setAdding(false), setEditing(null)))}
          sites={data.sites}
          today={data.today}
          editing={editing}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? null : setRemoving(null))}
        destructive
        title="Remove this new work?"
        description={removing ? `${removing.title} leaves the list.` : ''}
        confirmLabel="Remove"
        loading={pending === 'remove'}
        onConfirm={async () => {
          if (
            removing &&
            (await run('remove', () => removeSignalAction({ signalId: removing.id }), {
              success: 'New work removed',
            }))
          )
            setRemoving(null);
        }}
      />
    </Panel>
  );
}

function CountsPanel({ data }: { readonly data: PlanPageDto }) {
  const [indirect, setIndirect] = useState(false);
  const [rate, setRate] = useState(false);
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Settings2 aria-hidden className="size-4 text-icon" />
          How the plan counts
        </span>
      }
    >
      <dl className="grid gap-3 text-sm sm:grid-cols-3" data-testid="plan-counts">
        <div>
          <dt className="text-xs text-fg-secondary">One person is one shift of</dt>
          <dd className="font-medium text-fg">
            {data.shift
              ? `${hours100Text(Math.round((data.shift.paidMinutes * 100) / 60))} paid hours (${data.shift.templateName})`
              : 'No default shift yet'}
          </dd>
          <dd className="text-xs text-fg-muted">
            The site default shift template.{' '}
            {data.can.manage ? (
              <Link href={routes.scheduleTemplates()} className="text-fg-link hover:underline">
                Change it on Shift templates
              </Link>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-secondary">Time not on a job</dt>
          <dd className="font-medium text-fg tabular-nums">{data.indirectBp / 100}% of work hours</dd>
          <dd className="text-xs text-fg-muted">
            Unless a day has its own hours.{' '}
            {data.can.settings ? (
              <button
                type="button"
                className="text-fg-link hover:underline"
                onClick={() => setIndirect(true)}
                data-testid="indirect-change"
              >
                Change
              </button>
            ) : null}
          </dd>
        </div>
        {data.can.pay ? (
          <div>
            <dt className="text-xs text-fg-secondary">A temp costs</dt>
            <dd className="font-medium text-fg tabular-nums" data-testid="plan-temp-rate">
              {data.tempRate ? `${formatCents(data.tempRate.cents)} an hour` : 'Not set'}
            </dd>
            <dd className="text-xs text-fg-muted">
              {data.tempRate
                ? `${data.tempRate.className}, the Crew wage only, not the real cost.`
                : 'Set a temp wage to see what people short will cost.'}{' '}
              {data.loadedRate ? (
                <span data-testid="plan-loaded-rate">
                  {`Pulse says an hour really costs ${formatCents(data.loadedRate.cents)} with the agency fee.`}{' '}
                </span>
              ) : null}
              {data.can.payManage && data.tempClasses.length > 0 ? (
                <button
                  type="button"
                  className="text-fg-link hover:underline"
                  onClick={() => setRate(true)}
                  data-testid="temp-change"
                >
                  {data.tempRate ? 'Change' : 'Set it'}
                </button>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {indirect ? (
        <IndirectDialog
          open
          onOpenChange={setIndirect}
          bp={data.indirectBp}
          pulseConnected={data.pulseConnected}
        />
      ) : null}
      {rate ? (
        <TempRateDialog
          open
          onOpenChange={setRate}
          classes={data.tempClasses}
          current={data.tempRate ? { classId: data.tempRate.classId, cents: data.tempRate.cents } : null}
        />
      ) : null}
    </Panel>
  );
}

export function PlanView({
  data,
  day: dayParam,
}: {
  readonly data: PlanPageDto;
  readonly day: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const firstShort = data.days.find((entry) => entry.state === 'short')?.date;
  const [picked, setPicked] = useState<string>(
    dayParam && data.days.some((entry) => entry.date === dayParam) ? dayParam : (firstShort ?? data.today),
  );
  const [inputOpen, setInputOpen] = useState(false);
  const [editing, setEditing] = useState<PlanInputDto | null>(null);
  const day = data.days.find((entry) => entry.date === picked) ?? data.days[0]!;
  const totals = useMemo(() => {
    const short = data.days.filter((entry) => entry.state === 'short');
    return {
      days: short.length,
      people: short.reduce((sum, entry) => sum + (entry.calc.gap ?? 0), 0),
      cost: short.reduce((sum, entry) => sum + (entry.tempCostCents ?? 0), 0),
    };
  }, [data.days]);
  const pick = (date: string) => {
    setPicked(date);
    const params = new URLSearchParams({ site: data.site.id, day: date });
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    // On a phone the day's detail sits below 14 cards: bring it into view so the tap visibly does something.
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      requestAnimationFrame(() =>
        document
          .getElementById('plan-day-detail')
          ?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }),
      );
    }
  };
  const lookupPace = (activity: PlanActivity, date: string) => {
    const found = pickPace({ pace: null, siteId: data.site.id, activity, workDate: date }, data.paces);
    return { pace: found.pace, words: PACE_SOURCE_WORDS[found.source].toLowerCase() };
  };
  const anyWork = data.days.some((entry) => entry.hasWork);
  // Days whose hours leave rows out because they have no pace: the plan cannot vouch for them.
  const unpacedDays = data.days.filter((entry) => entry.hasWork && entry.calc.missingPace.length > 0).length;

  return (
    <div className="flex flex-col gap-4" data-testid="plan-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {data.sites.length > 1 ? (
          <div className="w-56">
            <Select
              aria-label="Site"
              value={data.site.id}
              onValueChange={(site) => router.push(`${pathname}?site=${site}`)}
              options={data.sites.map((site) => ({ value: site.id, label: `${site.name} (${site.code})` }))}
              data-testid="plan-site"
            />
          </div>
        ) : (
          <span className="text-sm font-medium text-fg">{data.site.name}</span>
        )}
        <p className="text-sm text-fg-secondary" data-testid="plan-summary" aria-live="polite">
          {!anyWork
            ? 'No work planned in the next 14 days yet.'
            : !data.shift
              ? 'The plan cannot count people until this site has a default shift.'
              : totals.days === 0 && unpacedDays > 0
                ? `No day is short yet, but ${unpacedDays} ${unpacedDays === 1 ? 'day has' : 'days have'} work without a pace, so ${unpacedDays === 1 ? 'it is' : 'they are'} not counted.`
                : totals.days === 0
                  ? 'Every planned day in the next 14 has enough people.'
                  : `${totals.days} ${totals.days === 1 ? 'day is' : 'days are'} short, ${totals.people} ${totals.people === 1 ? 'person' : 'people'} in all${data.can.pay && totals.cost > 0 ? `, about ${formatCents(totals.cost)} in temps` : ''}.`}
        </p>
      </div>

      {!data.shift ? (
        <Panel>
          <Teach
            size="sm"
            icon={AlertTriangle}
            title="Pick a default shift for this site"
            why="The plan turns hours into people with the paid hours of one shift. Mark one shift template as the default for this site, and the people needed show up here."
            actions={
              data.can.manage ? (
                <ButtonLink href={routes.scheduleTemplates()} size="sm">
                  Open Shift templates
                </ButtonLink>
              ) : null
            }
          />
        </Panel>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7" data-testid="plan-days">
        {data.days.map((entry) => (
          <DayCard
            key={entry.date}
            day={entry}
            selected={entry.date === day.date}
            onPick={() => pick(entry.date)}
            today={data.today}
            pay={data.can.pay}
          />
        ))}
      </div>

      <DayDetail
        data={data}
        day={day}
        onAdd={() => {
          setEditing(null);
          setInputOpen(true);
        }}
        onEdit={(input) => {
          setEditing(input);
          setInputOpen(true);
        }}
      />

      <div className="grid gap-4 xl:grid-cols-2">
        <SignalsPanel data={data} />
        <PastPanel data={data} />
      </div>

      <CountsPanel data={data} />

      {inputOpen ? (
        <InputDialog
          key={editing?.id ?? `new-${day.date}`}
          open
          onOpenChange={(open) => {
            setInputOpen(open);
            if (!open) setEditing(null);
          }}
          siteId={data.site.id}
          siteName={data.site.name}
          date={day.date}
          dates={data.days.map((entry) => entry.date)}
          editing={editing}
          lookupPace={lookupPace}
        />
      ) : null}
    </div>
  );
}

'use client';
/**
 * Report building blocks shared by Dashboards (portfolio + per project) and the project
 * Overview: KPI tiles, burn-up/burn-down, status donut, tasks finished per week, days to finish, open
 * tasks per person, overdue by person and "finished this week". All read a `ReportDTO` from
 * `useReport()`. A number has one home (docs/design/UI-NOISE.md rule 4): the weekly average and the typical
 * time to finish live on their charts, not on tiles too.
 */
import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, Inbox, UserX } from 'lucide-react';
import { StatRow, StatTile } from '@kitstak/ui/dashboard';
import { ToggleGroup } from '@/components/ui';
import { PersonAvatar } from '@/components/pm';
import { Panel } from '@/components/layout/page';
import { shortDate } from '@/lib/report-math';
import { routes } from '@/lib/routes';
import { NONE } from '@/features/views/view-state';
import type { ReportDTO } from '@/lib/types';
import { LocalTime } from '@/features/task/local-time';
import { ColumnChart, DonutChart, LineChart, StackedBars } from './charts';
import { showsOverdueByPerson, showsWorkload } from './report-visibility';

export const SERIES = {
  scope: 'var(--chart-1)',
  done: 'var(--label-green)',
  remaining: 'var(--chart-1)',
  ideal: 'var(--chart-5)',
  velocity: 'var(--chart-2)',
  cycle: 'var(--chart-4)',
  inProgress: 'var(--label-blue)',
  todo: 'var(--label-gray)',
  overdue: 'var(--danger)',
} as const;

const days = (value: number | null) =>
  value === null ? 'No data' : value < 1 ? '<1 day' : `${value} ${value === 1 ? 'day' : 'days'}`;

/** Anchors for the sections a KPI tile can point at on this page. */
const SECTION_ID = {
  workload: 'report-workload',
  overdue: 'report-overdue',
  completed: 'report-completed',
} as const;

const anchor = (id: string) => `#${id}`;

interface KpiLinks {
  readonly open: string;
  readonly overdue: string;
  readonly unassigned: string;
}

/**
 * Where each count goes. One project: its list view, already filtered. The whole portfolio has no
 * single task list, so the tiles go to the breakdown of the same count further down this page.
 */
function kpiLinks(report: ReportDTO): KpiLinks {
  const { scope } = report;
  if (scope.kind === 'project') {
    const list = routes.projectTab(scope.key, 'list');
    return {
      open: `${list}?done=hide`,
      overdue: `${list}?due=overdue&done=hide`,
      unassigned: `${list}?assignee=${NONE}&done=hide`,
    };
  }
  const perPerson = showsWorkload(report) ? anchor(SECTION_ID.workload) : routes.projects();
  return {
    open: perPerson,
    overdue: showsOverdueByPerson(report) ? anchor(SECTION_ID.overdue) : perPerson,
    unassigned: perPerson,
  };
}

/** The headline numbers: the shared StatTile, each one a link to what it counts. */
export function KpiTiles({ report }: { readonly report: ReportDTO }) {
  const t = report.totals;
  const delta = t.completedThisWeek - t.completedLastWeek;
  const links = kpiLinks(report);
  const portfolio = report.scope.kind === 'portfolio';
  return (
    <StatRow label="Report totals" data-testid="report-kpis">
      <StatTile
        label={portfolio ? 'All open tasks' : 'Open tasks'}
        value={t.open}
        href={links.open}
        help="Tasks that are not done yet, whoever they belong to, the same count as the Portal tile. Subtasks count with their parent task."
        data-testid="report-kpi"
      />
      {t.completedThisWeek > 0 || t.completedLastWeek > 0 ? (
        <StatTile
          label={portfolio ? 'Done by everyone this week' : 'Done this week'}
          value={t.completedThisWeek}
          href={anchor(SECTION_ID.completed)}
          delta={{
            text:
              delta === 0
                ? 'Same as last week'
                : `${Math.abs(delta)} ${delta > 0 ? 'more' : 'fewer'} than last week`,
            direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat',
            tone: delta > 0 ? 'good' : delta < 0 ? 'bad' : 'neutral',
          }}
          help="Tasks finished since Monday, compared with all of last week."
          data-testid="report-kpi"
        />
      ) : null}
      {t.overdue > 0 ? (
        <StatTile
          label="Overdue"
          value={t.overdue}
          href={links.overdue}
          help="Open tasks whose due date has passed."
          data-testid="report-kpi"
        />
      ) : null}
      {t.unassigned > 0 ? (
        <StatTile
          label="Unassigned"
          value={t.unassigned}
          href={links.unassigned}
          help="Open tasks nobody is assigned to yet."
          data-testid="report-kpi"
        />
      ) : null}
    </StatRow>
  );
}

export function BurnPanel({
  report,
  className,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
}) {
  const [mode, setMode] = useState<'up' | 'down'>('up');
  const labels = report.burn.map((point) => point.date);
  const todayIndex = labels.findIndex((date) => date >= report.today);
  const hasIdeal = report.burn.some((point) => point.ideal !== null);
  const series =
    mode === 'up'
      ? [
          {
            id: 'scope',
            label: 'Total work',
            color: SERIES.scope,
            values: report.burn.map((p) => p.scope),
            dashed: false,
          },
          {
            id: 'done',
            label: 'Done',
            color: SERIES.done,
            values: report.burn.map((p) => p.done),
            area: true,
          },
        ]
      : [
          {
            id: 'remaining',
            label: 'Work left',
            color: SERIES.remaining,
            values: report.burn.map((p) => p.remaining),
            area: true,
          },
          ...(hasIdeal
            ? [
                {
                  id: 'ideal',
                  label: 'On-time pace',
                  color: SERIES.ideal,
                  values: report.burn.map((p) => p.ideal),
                  dashed: true,
                },
              ]
            : []),
        ];
  return (
    <Panel
      className={className}
      title={mode === 'up' ? 'Burn-up' : 'Burn-down'}
      action={
        <ToggleGroup
          className="-my-1"
          label="Chart type"
          size="sm"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'up', label: 'Burn-up' },
            { value: 'down', label: 'Burn-down' },
          ]}
        />
      }
    >
      <LineChart
        title={mode === 'up' ? 'Burn-up: total work and done' : 'Burn-down: work left'}
        series={series}
        labels={labels}
        formatLabel={shortDate}
        markerIndex={report.to > report.today && todayIndex >= 0 ? todayIndex : null}
        valueSuffix=" tasks"
      />
    </Panel>
  );
}

export function StatusPanel({
  report,
  className,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
}) {
  return (
    <Panel className={className} title="All tasks by status">
      <DonutChart
        title="All tasks by status, done included"
        centerLabel="open and done"
        slices={report.statusDistribution.map((slice) => ({
          id: slice.id,
          label: slice.name,
          value: slice.count,
          color: `var(--label-${slice.color})`,
        }))}
      />
    </Panel>
  );
}

export function VelocityPanel({
  report,
  className,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
}) {
  const [unit, setUnit] = useState<'tasks' | 'points'>('tasks');
  const hasPoints = report.weeks.some((week) => week.points > 0);
  const current = report.weeks.length - 1;
  const values = report.weeks.map((week) => (unit === 'tasks' ? week.completed : week.points));
  const full = values.slice(0, -1);
  const average = full.length ? Math.round((full.reduce((sum, v) => sum + v, 0) / full.length) * 10) / 10 : 0;
  return (
    <Panel
      className={className}
      title={unit === 'tasks' ? 'Tasks finished each week' : 'Points finished each week'}
      action={
        hasPoints ? (
          <ToggleGroup
            className="-my-1"
            label="Count"
            size="sm"
            value={unit}
            onValueChange={setUnit}
            options={[
              { value: 'tasks', label: 'Tasks' },
              { value: 'points', label: 'Points' },
            ]}
          />
        ) : null
      }
    >
      <ColumnChart
        title={`${unit === 'tasks' ? 'Tasks' : 'Points'} finished per week`}
        color={SERIES.velocity}
        reference={average > 0 ? { value: average, label: `Avg ${average}` } : null}
        data={report.weeks.map((week, index) => ({
          id: week.weekStart,
          label: index === current ? 'This wk' : shortDate(week.weekStart),
          value: values[index] ?? 0,
          highlight: index === current,
          description: `Week of ${shortDate(week.weekStart)}: ${week.completed} ${week.completed === 1 ? 'task' : 'tasks'} finished${hasPoints ? `, ${week.points} points` : ''}, ${week.created} added`,
        }))}
      />
    </Panel>
  );
}

export function CycleTimePanel({
  report,
  className,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
}) {
  const current = report.weeks.length - 1;
  return (
    <Panel
      className={className}
      title="Days to finish a task"
      action={
        report.totals.medianCycleDays !== null ? (
          <span className="text-sm text-fg-secondary">Typical: {days(report.totals.medianCycleDays)}</span>
        ) : null
      }
    >
      <ColumnChart
        title="Typical days to finish a task, per week"
        color={SERIES.cycle}
        formatValue={(value) => `${value}d`}
        data={report.weeks.map((week, index) => ({
          id: week.weekStart,
          label: index === current ? 'This wk' : shortDate(week.weekStart),
          value: week.medianCycleDays,
          highlight: index === current,
          description:
            week.medianCycleDays === null
              ? `Week of ${shortDate(week.weekStart)}: nothing finished`
              : `Week of ${shortDate(week.weekStart)}: typical task took ${days(week.medianCycleDays).toLowerCase()} (${week.completed} finished)`,
        }))}
      />
    </Panel>
  );
}

function personLabel(id: string | null) {
  return id ? (
    <PersonAvatar userId={id} size="xs" showName />
  ) : (
    <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
      <UserX aria-hidden className="size-4" />
      Unassigned
    </span>
  );
}

export function WorkloadPanel({
  report,
  className,
  personText,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
  readonly personText: (id: string | null) => string;
}) {
  return (
    <Panel id={SECTION_ID.workload} className={className} title="Open tasks per person">
      <div className="mb-3">
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" aria-hidden>
          <li className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: SERIES.overdue }} />
            Overdue
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: SERIES.inProgress }} />
            In progress
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: SERIES.todo }} />
            To do
          </li>
        </ul>
      </div>
      <StackedBars
        title="Open tasks per person"
        emptyText="No open tasks. Nice work!"
        rows={report.people.map((person) => {
          const overdue = person.overdue;
          const inProgress = Math.max(0, person.inProgress - Math.min(person.inProgress, overdue));
          const todo = Math.max(0, person.open - overdue - inProgress);
          return {
            id: person.assigneeId ?? 'none',
            label: personLabel(person.assigneeId),
            text: personText(person.assigneeId),
            segments: [
              { label: 'Overdue', value: overdue, color: SERIES.overdue },
              { label: 'In progress', value: inProgress, color: SERIES.inProgress },
              { label: 'To do', value: todo, color: SERIES.todo },
            ],
            trailing: (
              <span>
                <strong className="font-semibold text-fg">{person.open}</strong>
                {person.points ? <span className="ml-1">· {person.points} pts</span> : null}
              </span>
            ),
          };
        })}
      />
    </Panel>
  );
}

export function OverduePanel({
  report,
  className,
  personText,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
  readonly personText: (id: string | null) => string;
}) {
  const rows = report.people.filter((person) => person.overdue > 0).sort((a, b) => b.overdue - a.overdue);
  return (
    <Panel id={SECTION_ID.overdue} className={className} title="Overdue by person">
      <StackedBars
        title="Overdue tasks per person"
        emptyText="Nothing is overdue"
        rows={rows.map((person) => ({
          id: person.assigneeId ?? 'none',
          label: personLabel(person.assigneeId),
          text: personText(person.assigneeId),
          segments: [{ label: 'Overdue', value: person.overdue, color: SERIES.overdue }],
          trailing: <strong className="font-semibold text-danger-text">{person.overdue}</strong>,
        }))}
      />
    </Panel>
  );
}

export function CompletedPanel({
  report,
  className,
  taskHref,
}: {
  readonly report: ReportDTO;
  readonly className?: string;
  readonly taskHref: (key: string) => string;
}) {
  const list = report.completedThisWeek;
  return (
    <Panel id={SECTION_ID.completed} className={className} title="Finished this week" bodyClassName="p-2">
      {list.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <Inbox aria-hidden className="size-6 text-icon" />
          <p className="text-sm font-medium text-fg">Nothing finished yet this week</p>
        </div>
      ) : (
        <ul className="flex flex-col">
          {list.map((task) => (
            <li key={task.id}>
              <Link
                href={taskHref(task.key)}
                data-task-key={task.key}
                scroll={false}
                className="flex items-center gap-3 rounded-md px-2 py-2 text-sm outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
              >
                <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success" />
                <span className="w-16 shrink-0 font-key text-xs text-fg-muted">{task.key}</span>
                <span className="min-w-0 flex-1 truncate text-fg">{task.title}</span>
                <PersonAvatar userId={task.assigneeId} size="xs" />
                <LocalTime
                  iso={task.completedAt}
                  className="hidden w-24 shrink-0 text-right text-xs text-fg-muted sm:block"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

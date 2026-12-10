/** The Schedule tab of a person (docs/crew/SPEC.md 6.1 `/people/[id]`): their next 4 weeks of shifts, week by week. */
import Link from 'next/link';
import { CalendarDays, CalendarOff } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Badge } from '@/components/ui';
import type {
  PersonScheduleDto,
  PersonScheduleWeekDto,
  PersonShiftDto,
} from '@/server/domain/person-schedule';
import { hoursLabel } from '@/lib/schedule';
import { shortDay } from '@/lib/notices';
import { routes } from '@/lib/routes';

function weekBadge(week: PersonScheduleWeekDto) {
  if (week.status === 'published')
    return week.changedSincePublish ? (
      <Badge tone="warning">Sent, with changes not sent yet</Badge>
    ) : (
      <Badge tone="success">Sent to the crew</Badge>
    );
  if (week.status === 'draft') return <Badge tone="neutral">Draft, not sent yet</Badge>;
  return <Badge tone="neutral">No schedule yet</Badge>;
}

function OutBadge() {
  return (
    <Badge tone="info" icon={<CalendarOff aria-hidden className="size-3" />}>
      Out
    </Badge>
  );
}

type WeekRow = { readonly date: string; readonly shift: PersonShiftDto | null };

/** Shifts and days out in one list, by date: a day out sits on that day's shift, or on its own row when there is no shift. */
function weekRows(week: PersonScheduleWeekDto): WeekRow[] {
  const withShift = new Set(week.shifts.map((shift) => shift.workDate));
  const rows: WeekRow[] = [
    ...week.shifts.map((shift) => ({ date: shift.workDate, shift })),
    ...week.outDays.filter((day) => !withShift.has(day)).map((date) => ({ date, shift: null })),
  ];
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** "3 shifts, 24.00 paid hours. Out for 2 shifts that a supervisor still needs to take off the schedule." */
function weekTotal(week: PersonScheduleWeekDto): string {
  const working = week.shifts.length - week.outShifts;
  const base = `${working} ${working === 1 ? 'shift' : 'shifts'}, ${hoursLabel(week.paidMinutes)} paid hours`;
  if (week.outShifts === 0) return base;
  return `${base}. Out for ${week.outShifts} ${week.outShifts === 1 ? 'shift' : 'shifts'} still on the schedule. Open the week to take them off.`;
}

export function PersonSchedule({ name, data }: { readonly name: string; readonly data: PersonScheduleDto }) {
  const total = data.weeks.reduce((sum, week) => sum + week.shifts.length, 0);
  return (
    <div className="flex flex-col gap-4" data-testid="person-schedule">
      {total === 0 && data.weeks.every((week) => week.outDays.length === 0) ? (
        <Panel>
          <Teach
            icon={CalendarDays}
            size="sm"
            title={`${name} has no shifts in the next 4 weeks`}
            why="Shifts show here once a supervisor puts this person on the schedule. Sent weeks and drafts both show."
            actions={
              <Link
                href={routes.schedule(data.siteId)}
                className="text-sm font-medium text-fg-link hover:underline"
              >
                Open the schedule
              </Link>
            }
            testId="person-schedule-empty"
          />
        </Panel>
      ) : null}
      {total > 0 || data.weeks.some((week) => week.outDays.length > 0)
        ? data.weeks.map((week) => (
            <Panel
              key={week.weekStart}
              title={`Week of ${shortDay(week.weekStart)}`}
              action={
                <span className="flex flex-wrap items-center gap-2">
                  {weekBadge(week)}
                  <Link
                    href={routes.schedule(data.siteId, week.weekStart)}
                    className="text-sm font-medium text-fg-link hover:underline"
                  >
                    Open week
                  </Link>
                </span>
              }
            >
              {week.shifts.length === 0 && week.outDays.length === 0 ? (
                <p className="text-sm text-fg-muted">No shifts this week.</p>
              ) : (
                <ul className="divide-y divide-border-subtle" data-testid="person-schedule-week">
                  {weekRows(week).map((row) =>
                    row.shift ? (
                      <li
                        key={row.shift.id}
                        className="flex flex-wrap items-center gap-3 py-2"
                        data-testid="person-shift"
                        data-out={row.shift.out ? 'true' : undefined}
                      >
                        <span
                          className={`w-24 text-sm font-medium ${row.shift.workDate < data.today ? 'text-fg-muted' : 'text-fg'}`}
                        >
                          {shortDay(row.shift.workDate)}
                        </span>
                        <span
                          className={`text-sm tabular-nums ${row.shift.out ? 'text-fg-muted line-through' : 'text-fg'}`}
                        >
                          {row.shift.time}
                        </span>
                        {row.shift.out ? <OutBadge /> : null}
                        <span className="text-xs text-fg-secondary">
                          {[row.shift.templateName, row.shift.areaName, row.shift.siteName]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        <span className="ml-auto text-xs text-fg-muted tabular-nums">
                          {row.shift.out ? 'Not counted' : `${hoursLabel(row.shift.paidMinutes)} h`}
                        </span>
                      </li>
                    ) : (
                      <li
                        key={`out-${row.date}`}
                        className="flex items-center gap-3 py-2"
                        data-testid="person-out-day"
                      >
                        <span className="w-24 text-sm font-medium text-fg">{shortDay(row.date)}</span>
                        <OutBadge />
                      </li>
                    ),
                  )}
                </ul>
              )}
              {week.shifts.length > 0 ? (
                <p className="mt-2 text-xs text-fg-muted" data-testid="person-week-total">
                  {weekTotal(week)}
                </p>
              ) : null}
            </Panel>
          ))
        : null}
    </div>
  );
}

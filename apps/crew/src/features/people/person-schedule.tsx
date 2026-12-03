/** The Schedule tab of a person (docs/crew/SPEC.md 6.1 `/people/[id]`): their next 4 weeks of shifts, week by week. */
import Link from 'next/link';
import { CalendarDays, CalendarOff } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Badge } from '@/components/ui';
import type { PersonScheduleDto, PersonScheduleWeekDto } from '@/server/domain/person-schedule';
import { hoursLabel } from '@/lib/schedule';
import { shortDay } from '@/lib/notices';
import { routes } from '@/lib/routes';

function weekBadge(week: PersonScheduleWeekDto) {
  if (week.status === 'published') return week.changedSincePublish ? <Badge tone="warning">Sent, with changes not sent yet</Badge> : <Badge tone="success">Sent to the crew</Badge>;
  if (week.status === 'draft') return <Badge tone="neutral">Draft, not sent yet</Badge>;
  return <Badge tone="neutral">No schedule yet</Badge>;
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
              <Link href={routes.schedule(data.siteId)} className="text-sm font-medium text-fg-link hover:underline">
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
                  <Link href={routes.schedule(data.siteId, week.weekStart)} className="text-sm font-medium text-fg-link hover:underline">
                    Open week
                  </Link>
                </span>
              }
            >
              {week.shifts.length === 0 && week.outDays.length === 0 ? (
                <p className="text-sm text-fg-muted">No shifts this week.</p>
              ) : (
                <ul className="divide-y divide-border-subtle" data-testid="person-schedule-week">
                  {week.shifts.map((shift) => (
                    <li key={shift.id} className="flex flex-wrap items-center gap-3 py-2" data-testid="person-shift">
                      <span className={`w-24 text-sm font-medium ${shift.workDate < data.today ? 'text-fg-muted' : 'text-fg'}`}>{shortDay(shift.workDate)}</span>
                      <span className="text-sm text-fg tabular-nums">{shift.time}</span>
                      <span className="text-xs text-fg-secondary">{[shift.templateName, shift.areaName, shift.siteName].filter(Boolean).join(' · ')}</span>
                      <span className="ml-auto text-xs text-fg-muted tabular-nums">{hoursLabel(shift.paidMinutes)} h</span>
                    </li>
                  ))}
                  {week.outDays.map((day) => (
                    <li key={`out-${day}`} className="flex items-center gap-3 py-2" data-testid="person-out-day">
                      <span className="w-24 text-sm font-medium text-fg">{shortDay(day)}</span>
                      <Badge tone="info" icon={<CalendarOff aria-hidden className="size-3" />}>
                        Out
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
              {week.shifts.length > 0 ? <p className="mt-2 text-xs text-fg-muted">{`${week.shifts.length} ${week.shifts.length === 1 ? 'shift' : 'shifts'}, ${hoursLabel(week.paidMinutes)} paid hours`}</p> : null}
            </Panel>
          ))
        : null}
    </div>
  );
}

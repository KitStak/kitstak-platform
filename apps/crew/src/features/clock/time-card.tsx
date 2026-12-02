import Link from 'next/link';
import { Camera, ChevronLeft, ChevronRight, CloudOff, MapPinOff, ShieldAlert, TriangleAlert } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Badge } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { CardDayDto, TimeCardDto } from '@/server/domain/time-card-view';
import { addDays, formatDate } from '@/lib/dates';
import { hoursText } from '@/lib/time/round';

const dayName = (date: string) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

function Totals({ card }: { readonly card: TimeCardDto }) {
  const cells = [
    { label: 'Worked', value: card.workedMinutes, strong: true },
    { label: 'Regular', value: card.regularMinutes },
    { label: 'Overtime', value: card.otMinutes },
    { label: 'Double time', value: card.dtMinutes },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="card-totals">
      {cells.map((cell) => (
        <div key={cell.label} className="rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs">
          <p className="text-xs text-fg-secondary">{cell.label}</p>
          <p className={cn('mt-1 font-semibold tabular-nums text-fg', cell.strong ? 'text-3xl' : 'text-2xl')}>{hoursText(cell.value)}</p>
          <p className="text-xs text-fg-muted">hours</p>
        </div>
      ))}
    </div>
  );
}

function SegmentBar({ day }: { readonly day: CardDayDto }) {
  const total = day.segments.reduce((sum, segment) => sum + segment.minutes, 0);
  if (total === 0) return null;
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-sunken" role="img" aria-label={day.segments.map((segment) => `${segment.kind === 'work' ? 'Work' : segment.kind === 'paid_break' ? 'Paid break' : 'Unpaid break'} ${segment.start} to ${segment.end}`).join(', ')}>
      {day.segments.map((segment, index) => (
        <span
          key={`${segment.start}${index}`}
          className={segment.kind === 'work' ? 'bg-success' : segment.kind === 'paid_break' ? 'bg-info' : 'bg-warning-accent'}
          style={{ width: `${(segment.minutes / total) * 100}%` }}
        />
      ))}
    </div>
  );
}

function Day({ day }: { readonly day: CardDayDto }) {
  const blocking = day.exceptions.some((entry) => entry.blocking);
  return (
    <section className={cn('rounded-xl border bg-panel shadow-xs', blocking ? 'border-warning/50' : 'border-border-subtle')} data-testid="card-day">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <h3 className="text-base font-semibold text-fg">{dayName(day.date)}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {day.inProgress ? <Badge tone="success">Working now</Badge> : null}
          {day.exceptions.map((entry) => (
            <Badge key={entry.code} tone={entry.blocking ? 'warning' : 'neutral'} icon={entry.blocking ? <TriangleAlert aria-hidden className="size-3.5" /> : undefined}>
              {entry.label}
            </Badge>
          ))}
          <span className="ml-1 text-sm font-semibold text-fg tabular-nums">{hoursText(day.workedMinutes)} h</span>
        </div>
      </header>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
        <div className="flex flex-col gap-3">
          <ol className="flex flex-col gap-1">
            {day.punches.map((punch) => (
              <li key={punch.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-sm', punch.superseded ? 'text-fg-muted' : 'text-fg')}>
                <span className={cn('w-20 font-semibold tabular-nums', punch.superseded && 'line-through')}>{punch.time}</span>
                {punch.roundedTime ? <span className="text-xs text-fg-secondary tabular-nums">counts from {punch.roundedTime}</span> : null}
                <span className={cn('font-medium', punch.superseded && 'line-through')}>{punch.label}</span>
                {punch.areaName ? <span className="text-fg-secondary">{punch.areaName}</span> : null}
                <span className="text-xs text-fg-muted">
                  {punch.source}
                  {punch.deviceName ? `, ${punch.deviceName}` : ''}
                </span>
                {punch.queued ? (
                  <span className="inline-flex items-center gap-1 text-xs text-fg-secondary" title="Made while the tablet was offline">
                    <CloudOff aria-hidden className="size-3.5" />
                    Sent later
                  </span>
                ) : null}
                {!punch.verified ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-warning-text">
                    <ShieldAlert aria-hidden className="size-3.5" />
                    PIN did not match
                  </span>
                ) : null}
                {punch.insideFence === false ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-warning-text">
                    <MapPinOff aria-hidden className="size-3.5" />
                    {punch.fenceDistanceM !== null ? `${punch.fenceDistanceM >= 1000 ? `${(punch.fenceDistanceM / 1000).toFixed(1)} km` : `${punch.fenceDistanceM} m`} from the site` : 'No location'}
                  </span>
                ) : null}
                {punch.hasPhoto ? <Camera aria-label="Photo taken" className="size-3.5 text-icon" /> : null}
              </li>
            ))}
          </ol>
          <SegmentBar day={day} />
          <p className="text-xs text-fg-secondary">
            Work and paid breaks {hoursText(day.workedMinutes)} h
            {day.paidBreakMinutes > 0 ? `, of which ${day.paidBreakMinutes} min paid break` : ''}
            {day.unpaidBreakMinutes > 0 ? `. Unpaid break ${day.unpaidBreakMinutes} min.` : '.'}
          </p>
          {blocking ? <p className="rounded-lg bg-warning-subtle px-3 py-2 text-xs text-warning-text">Crew never guesses a missing punch. No time counts after the last punch until a supervisor adds the missing one with a reason.</p> : null}
        </div>
        <div className="rounded-lg bg-sunken p-3">
          <dl className="grid grid-cols-3 gap-2 text-center">
            {(
              [
                ['Regular', day.regularMinutes],
                ['Overtime', day.otMinutes],
                ['Double', day.dtMinutes],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-fg-muted">{label}</dt>
                <dd className="text-base font-semibold text-fg tabular-nums">{hoursText(value)}</dd>
              </div>
            ))}
          </dl>
          <details className="mt-3 text-xs text-fg-secondary">
            <summary className="cursor-pointer font-medium text-fg-link">How we got this</summary>
            <ul className="mt-2 flex list-disc flex-col gap-1 pl-4">
              {day.why.map((line) => (
                <li key={line}>{line}</li>
              ))}
              {day.breakChecks.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </div>
      </div>
    </section>
  );
}

/** One person's week, day by day (docs/crew/SPEC.md 6.1 `/time/[personId]`). Read only. */
export function TimeCard({ card, weekHref }: { readonly card: TimeCardDto; readonly weekHref: (week: string) => string }) {
  const isThisWeek = card.weekDates.includes(card.today);
  return (
    <div className="flex flex-col gap-4" data-testid="time-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Link href={weekHref(addDays(card.weekStart, -7))} className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted" aria-label="Last week">
            <ChevronLeft aria-hidden className="size-4" />
          </Link>
          <p className="px-2 text-sm font-semibold text-fg">
            Week of {formatDate(card.weekStart)}
            {isThisWeek ? <span className="ml-2 font-normal text-fg-secondary">This week</span> : null}
          </p>
          <Link href={weekHref(addDays(card.weekStart, 7))} className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted" aria-label="Next week">
            <ChevronRight aria-hidden className="size-4" />
          </Link>
          {!isThisWeek ? (
            <Link href={weekHref(card.today)} className="ml-2 text-sm font-medium text-fg-link hover:underline">
              This week
            </Link>
          ) : null}
        </div>
        {card.blocking > 0 ? <Badge tone="warning">{card.blocking === 1 ? '1 day needs a fix' : `${card.blocking} days need a fix`}</Badge> : <Badge tone="success">Nothing to fix</Badge>}
      </div>
      <Totals card={card} />
      {card.days.length === 0 ? (
        <Panel>
          <p className="text-sm text-fg-secondary">No punches this week. Punches from the time clock and the phone clock show up here as they happen.</p>
        </Panel>
      ) : (
        card.days.map((day) => <Day key={day.date} day={day} />)
      )}
      <Panel title="Rules for this week">
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-fg-secondary">
          {card.rules.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

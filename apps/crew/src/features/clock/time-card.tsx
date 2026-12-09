import Link from 'next/link';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  History,
  Lock,
  MapPinOff,
  ShieldAlert,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Badge } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { CardDayDto, TimeCardDto } from '@/server/domain/time-card-view';
import { AddPunchButton, ChangePunchButton, PunchFixMenu } from '@/features/time/fix-button';
import type { FixPunchKind } from '@/features/time/fix-dialog';
import { addDays, formatDate, formatWhen } from '@/lib/dates';
import { hours100Text } from '@/lib/time/hours';
import { hoursText, minutesToHours100 } from '@/lib/time/round';

const dayName = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));

function Totals({ card }: { readonly card: TimeCardDto }) {
  const cells = [
    { label: 'Worked', value: card.hours100.worked, strong: true },
    { label: 'Regular', value: card.hours100.regular },
    { label: 'Overtime', value: card.hours100.overtime },
    { label: 'Double time', value: card.hours100.doubleTime },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="card-totals">
      {cells.map((cell) => (
        <div key={cell.label} className="rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs">
          <p className="text-xs text-fg-secondary">{cell.label}</p>
          <p className={cn('mt-1 font-semibold tabular-nums text-fg', cell.strong ? 'text-3xl' : 'text-2xl')}>
            {hours100Text(cell.value)}
          </p>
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
    <div
      className="flex h-3 w-full overflow-hidden rounded-full bg-sunken"
      role="img"
      aria-label={day.segments
        .map(
          (segment) =>
            `${segment.kind === 'work' ? 'Work' : segment.kind === 'paid_break' ? 'Paid break' : 'Unpaid break'} ${segment.start} to ${segment.end}`,
        )
        .join(', ')}
    >
      {day.segments.map((segment, index) => (
        <span
          key={`${segment.start}${index}`}
          className={
            segment.kind === 'work'
              ? 'bg-success'
              : segment.kind === 'paid_break'
                ? 'bg-info'
                : 'bg-warning-accent'
          }
          style={{ width: `${(segment.minutes / total) * 100}%` }}
        />
      ))}
    </div>
  );
}

function Day({ day, card }: { readonly day: CardDayDto; readonly card: TimeCardDto }) {
  const blocking = day.exceptions.some((entry) => entry.blocking);
  const fixable = card.canFix && !day.inProgress;
  const firstMissing =
    day.exceptions.find((entry) => entry.code === 'missing_break_end' || entry.code === 'missing_out')
      ?.code ?? null;
  const history = card.history.filter((entry) => entry.workDate === day.date);
  const base = { personId: card.person.id, personName: card.person.name, workDate: day.date };
  const outOfOrder = day.exceptions.some((entry) => entry.code === 'sequence')
    ? day.punches.find((punch) => !punch.superseded && punch.flags.includes('sequence'))
    : undefined;
  const missingText = day.exceptions.some(
    (entry) => entry.code === 'missing_out' || entry.code === 'missing_break_end',
  );
  return (
    <section
      className={cn(
        'rounded-xl border bg-panel shadow-xs',
        blocking ? 'border-warning/50' : 'border-border-subtle',
      )}
      data-testid="card-day"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <h3 className="text-base font-semibold text-fg">{dayName(day.date)}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          {day.inProgress ? <Badge tone="success">Working now</Badge> : null}
          {day.edits > 0 ? (
            <Badge tone="info" icon={<History aria-hidden className="size-3.5" />}>
              {day.edits === 1 ? 'Fixed once' : `Fixed ${day.edits} times`}
            </Badge>
          ) : null}
          {day.exceptions.map((entry) => (
            <Badge
              key={entry.code}
              tone={entry.blocking ? 'warning' : 'neutral'}
              icon={entry.blocking ? <TriangleAlert aria-hidden className="size-3.5" /> : undefined}
            >
              {entry.label}
            </Badge>
          ))}
          <span className="ml-1 text-sm font-semibold text-fg tabular-nums">
            {hours100Text(
              minutesToHours100(day.regularMinutes) +
                minutesToHours100(day.otMinutes) +
                minutesToHours100(day.dtMinutes),
            )}{' '}
            h
          </span>
        </div>
      </header>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
        <div className="flex flex-col gap-3">
          <ol className="flex flex-col gap-1">
            {day.punches.map((punch) => (
              <li
                key={punch.id}
                className={cn(
                  'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-sm hover:bg-muted',
                  punch.superseded ? 'text-fg-muted' : 'text-fg',
                )}
                data-testid={punch.superseded ? 'card-punch-old' : 'card-punch'}
              >
                <span className={cn('w-20 font-semibold tabular-nums', punch.superseded && 'line-through')}>
                  {punch.time}
                </span>
                {punch.roundedTime ? (
                  <span className="text-xs text-fg-secondary tabular-nums">
                    counts from {punch.roundedTime}
                  </span>
                ) : null}
                <span className={cn('font-medium', punch.superseded && 'line-through')}>{punch.label}</span>
                {punch.areaName ? <span className="text-fg-secondary">{punch.areaName}</span> : null}
                <span className="text-xs text-fg-muted">
                  {punch.source}
                  {punch.deviceName ? `, ${punch.deviceName}` : ''}
                </span>
                {punch.queued ? (
                  <span
                    className="inline-flex items-center gap-1 text-xs text-fg-secondary"
                    title="Made while the tablet was offline"
                  >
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
                    {punch.fenceDistanceM !== null
                      ? `${punch.fenceDistanceM >= 1000 ? `${(punch.fenceDistanceM / 1000).toFixed(1)} km` : `${punch.fenceDistanceM} m`} from the site`
                      : 'No location'}
                  </span>
                ) : null}
                {punch.hasPhoto ? <Camera aria-label="Photo taken" className="size-3.5 text-icon" /> : null}
                {punch.fromFix ? <Badge tone="info">Added by a fix</Badge> : null}
                {punch.flags.includes('sequence') && !punch.superseded ? (
                  <span className="text-xs text-fg-secondary">Arrived out of order</span>
                ) : null}
                {fixable && !punch.superseded ? (
                  <span className="ml-auto">
                    <PunchFixMenu
                      areas={card.areas}
                      target={{
                        ...base,
                        exception: firstMissing,
                        punch: {
                          id: punch.id,
                          kind: punch.kind as FixPunchKind,
                          breakKind: punch.breakKind,
                          label: punch.label,
                          time: punch.time,
                          clock24: punch.clock24,
                          areaId: punch.areaId,
                          nextDay: punch.nextDay,
                        },
                      }}
                    />
                  </span>
                ) : null}
                {punch.fixedNote ? (
                  <span className="basis-full text-xs text-fg-secondary sm:pl-[5.75rem]">
                    {punch.fixedNote}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
          <SegmentBar day={day} />
          <p className="text-xs text-fg-secondary">
            Work and paid breaks {hoursText(day.workedMinutes)} h
            {day.paidBreakMinutes > 0 ? `, of which ${day.paidBreakMinutes} min paid break` : ''}
            {day.unpaidBreakMinutes > 0 ? `. Unpaid break ${day.unpaidBreakMinutes} min.` : '.'}
          </p>
          {blocking && missingText ? (
            <p className="rounded-lg bg-warning-subtle px-3 py-2 text-xs text-warning-text">
              Crew never guesses a missing punch. No time counts after the last punch until a supervisor adds
              the missing one with a reason.
            </p>
          ) : null}
          {blocking && !missingText && outOfOrder ? (
            <p className="rounded-lg bg-warning-subtle px-3 py-2 text-xs text-warning-text">
              The {outOfOrder.label.toLowerCase()} at {outOfOrder.time} came from the tablet after it was
              offline, out of order. Check its time with the person or their lead, then save it with a reason.
            </p>
          ) : null}
          {fixable ? (
            <div className="flex flex-wrap gap-2">
              {!firstMissing && outOfOrder ? (
                <ChangePunchButton
                  areas={card.areas}
                  label="Fix: check the punch out of order"
                  testId="fix-sequence"
                  target={{
                    ...base,
                    exception: 'sequence',
                    punch: {
                      id: outOfOrder.id,
                      kind: outOfOrder.kind as FixPunchKind,
                      breakKind: outOfOrder.breakKind,
                      label: outOfOrder.label,
                      time: outOfOrder.time,
                      clock24: outOfOrder.clock24,
                      areaId: outOfOrder.areaId,
                      nextDay: outOfOrder.nextDay,
                    },
                  }}
                />
              ) : null}
              {firstMissing ? (
                <AddPunchButton
                  primary
                  areas={card.areas}
                  label={firstMissing === 'missing_out' ? 'Fix: add the clock out' : 'Fix: add the break end'}
                  target={{ ...base, action: 'add', exception: firstMissing }}
                  testId="fix-missing"
                />
              ) : null}
              <AddPunchButton
                areas={card.areas}
                label="Add a punch"
                target={{ ...base, action: 'add', addKind: 'in' }}
              />
            </div>
          ) : null}
          {history.length > 0 ? (
            <div className="rounded-lg border border-border-subtle p-3" data-testid="card-history">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-fg">
                <History aria-hidden className="size-3.5 text-icon" />
                Fixes on this day
              </p>
              <ol className="flex flex-col gap-2">
                {history.map((entry) => (
                  <li key={entry.id} className="text-xs text-fg-secondary">
                    <span className="font-medium text-fg">
                      {entry.kindLabel} by {entry.editedBy}, {formatWhen(entry.editedAt, card.timezone)}
                    </span>
                    <span className="block">
                      {entry.reasonLabel}: {entry.reason}
                    </span>
                    <span className="block tabular-nums">
                      {entry.before ? <span className="line-through">{entry.before}</span> : null}
                      {entry.before && entry.after ? <span> now </span> : null}
                      {entry.after ? (
                        <span>{entry.after}</span>
                      ) : entry.before ? (
                        <span> (removed)</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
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
export function TimeCard({
  card,
  weekHref,
}: {
  readonly card: TimeCardDto;
  readonly weekHref: (week: string) => string;
}) {
  const isThisWeek = card.weekDates.includes(card.today);
  return (
    <div className="flex flex-col gap-4" data-testid="time-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Link
            href={weekHref(addDays(card.weekStart, -7))}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted"
            aria-label="Last week"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Link>
          <p className="px-2 text-sm font-semibold text-fg">
            Week of {formatDate(card.weekStart)}
            {isThisWeek ? <span className="ml-2 font-normal text-fg-secondary">This week</span> : null}
          </p>
          <Link
            href={weekHref(addDays(card.weekStart, 7))}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border-input bg-panel hover:bg-muted"
            aria-label="Next week"
          >
            <ChevronRight aria-hidden className="size-4" />
          </Link>
          {!isThisWeek ? (
            <Link
              href={weekHref(card.today)}
              className="ml-2 text-sm font-medium text-fg-link hover:underline"
            >
              This week
            </Link>
          ) : null}
        </div>
        {card.locked ? (
          <Badge tone="info" icon={<Lock aria-hidden className="size-3.5" />}>
            Approved
          </Badge>
        ) : card.blocking > 0 ? (
          <Badge tone="warning">
            {card.blocking === 1 ? '1 day needs a fix' : `${card.blocking} days need a fix`}
          </Badge>
        ) : (
          <Badge tone="success">Nothing to fix</Badge>
        )}
      </div>
      {card.locked ? (
        <p
          className="flex items-start gap-2 rounded-xl border border-border-subtle bg-sunken px-4 py-3 text-sm text-fg-secondary"
          data-testid="card-locked"
        >
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-icon" />
          <span>
            {card.locked.approvedBy} approved this week on {formatWhen(card.locked.approvedAt, card.timezone)}
            . It is locked for payroll, so nobody can change a punch. Payroll can reopen it from Time if
            something is wrong.
          </span>
        </p>
      ) : card.canFix && card.blocking > 0 ? (
        <p className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning-subtle px-4 py-3 text-sm text-warning-text">
          <Wrench aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            Fix the days marked in amber before the week can be approved. Each fix keeps the original punch
            and asks why.
          </span>
        </p>
      ) : null}
      <Totals card={card} />
      {card.days.length === 0 ? (
        <Panel>
          <p className="text-sm text-fg-secondary">
            No punches this week. Punches from the time clock and the phone clock show up here as they happen.
          </p>
        </Panel>
      ) : (
        card.days.map((day) => <Day key={day.date} day={day} card={card} />)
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

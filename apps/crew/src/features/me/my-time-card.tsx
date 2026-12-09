import 'server-only';
import Link from 'next/link';
import { Clock3, Smartphone, TriangleAlert } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import type { TimeCardDto } from '@/server/domain/time-card-view';
import { formatDate } from '@/lib/dates';
import { hoursText } from '@/lib/time/round';
import { routes } from '@/lib/routes';

const short = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));

function Week({ card, label }: { readonly card: TimeCardDto; readonly label: string }) {
  return (
    <Link
      href={routes.timePerson(card.person.id, card.weekStart)}
      className="flex flex-col gap-2 rounded-xl border border-border-subtle p-4 transition-colors hover:border-border-strong hover:bg-muted"
      data-testid="my-week"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-fg">{label}</span>
        <span className="text-xs text-fg-muted">Week of {formatDate(card.weekStart)}</span>
      </span>
      <span className="text-3xl font-semibold text-fg tabular-nums">{hoursText(card.workedMinutes)} h</span>
      <span className="text-xs text-fg-secondary tabular-nums">
        {hoursText(card.regularMinutes)} regular · {hoursText(card.otMinutes)} overtime
        {card.dtMinutes > 0 ? ` · ${hoursText(card.dtMinutes)} double` : ''}
      </span>
      {card.days.length > 0 ? (
        <span className="flex flex-wrap gap-1.5">
          {card.days.map((day) => (
            <span
              key={day.date}
              className={`rounded-md px-1.5 py-0.5 text-xs tabular-nums ${day.exceptions.some((entry) => entry.blocking) ? 'bg-warning-subtle text-warning-text' : 'bg-sunken text-fg-secondary'}`}
            >
              {short(day.date)} {hoursText(day.workedMinutes)}
            </span>
          ))}
        </span>
      ) : (
        <span className="text-xs text-fg-muted">No punches.</span>
      )}
      {card.blocking > 0 ? (
        <span className="flex items-center gap-1.5 text-xs font-medium text-warning-text">
          <TriangleAlert aria-hidden className="size-3.5" />
          Something needs a fix. Your supervisor will add it with a reason.
        </span>
      ) : null}
    </Link>
  );
}

/** `/me`: my time card this week and last (docs/crew/SPEC.md 6.1). */
export function MyTimeCard({
  thisWeek,
  lastWeek,
}: {
  readonly thisWeek: TimeCardDto;
  readonly lastWeek: TimeCardDto;
}) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Clock3 aria-hidden className="size-4 text-icon" />
          My time card
        </span>
      }
      action={
        <ButtonLink href={routes.clock()} size="sm" icon={<Smartphone aria-hidden className="size-4" />}>
          Phone clock
        </ButtonLink>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2" data-testid="my-time-card">
        <Week card={thisWeek} label="This week" />
        <Week card={lastWeek} label="Last week" />
      </div>
    </Panel>
  );
}

'use client';
/**
 * The today board (docs/crew/SPEC.md 6.1 `/today`): per site, by area, who is clocked in (since
 * when, on break), who is scheduled and not here yet (late after grace in amber, with the minutes),
 * who already went home, and who is here with no shift. Refreshes every 30 seconds, so a supervisor
 * can keep it open on the floor. One tap opens the person's time card.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  AlarmClock,
  CalendarOff,
  Clock,
  Coffee,
  DoorOpen,
  HardHat,
  PhoneOff,
  RefreshCw,
  UserX,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { ButtonLink } from '@/components/crew/button-link';
import { Badge, Button, ToggleGroup } from '@/components/ui';
import { CalledOutDialog } from '@/features/attendance/event-bits';
import { cn } from '@/components/ui/cn';
import type { TodayPerson, TodaySite } from '@/server/domain/today-board';
import { routes } from '@/lib/routes';
import { FixDialog, type FixTarget } from '@/features/time/fix-dialog';
import { PUNCH_LABELS } from '@/lib/time/edits';

const REFRESH_MS = 30_000;

/** The fix dialog target for a row's "Edit time" (src/lib/time/today-fix.ts picks add or change). */
function fixTargetOf(person: TodayPerson): FixTarget | null {
  const fix = person.fix;
  if (!fix) return null;
  if (fix.action === 'add')
    return {
      personId: person.personId,
      personName: person.name,
      workDate: fix.workDate,
      action: 'add',
      addKind: 'in',
      suggestedTime: fix.suggestedTime,
      exception: null,
    };
  const punch = fix.punch;
  return {
    personId: person.personId,
    personName: person.name,
    workDate: fix.workDate,
    action: 'change',
    reasonCode: 'wrong_time',
    punch: {
      id: punch.id,
      kind: 'in',
      breakKind: null,
      label: PUNCH_LABELS.in ?? 'Clock in',
      time: punch.time,
      clock24: punch.clock24,
      areaId: punch.areaId,
      nextDay: punch.nextDay,
    },
  };
}

function PersonRow({
  person,
  kind,
  canOpen,
  onCallOut,
  onEditTime,
}: {
  readonly person: TodayPerson;
  readonly kind: 'here' | 'notHere' | 'done' | 'out';
  readonly canOpen: boolean;
  readonly onCallOut?: (person: TodayPerson) => void;
  readonly onEditTime?: (person: TodayPerson) => void;
}) {
  const late = kind === 'notHere' && person.lateMinutes !== null;
  const line =
    kind === 'here'
      ? person.state === 'on_break'
        ? `${person.breakKind === 'rest' ? 'Rest' : 'Meal'} break since ${person.sinceText ?? ''}`
        : `In since ${person.sinceText ?? ''}`
      : kind === 'out'
        ? `${person.outText ?? 'Out'}${person.shiftText ? `, shift ${person.shiftText}` : ''}`
        : kind === 'done'
          ? `Went home at ${person.doneText ?? ''}`
          : person.missed
            ? `Missed the shift (${person.shiftText ?? ''})`
            : late
              ? `${person.lateMinutes} minutes late`
              : `Starts ${person.shiftText?.split(' to ')[0] ?? ''}`;
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          'size-2.5 shrink-0 rounded-full',
          kind === 'here'
            ? person.state === 'on_break'
              ? 'bg-warning'
              : 'bg-success'
            : kind === 'done' || kind === 'out'
              ? 'bg-border-strong'
              : late
                ? 'bg-warning'
                : 'bg-border-default',
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{person.name}</span>
        <span
          className={cn(
            'block truncate text-xs',
            late ? 'font-semibold text-warning-text' : 'text-fg-secondary',
          )}
        >
          {line}
        </span>
      </span>
      {person.kind === 'temp' ? <Badge tone="neutral">Temp</Badge> : null}
      {kind === 'here' && person.state === 'on_break' ? (
        <Coffee aria-label="On break" className="size-4 shrink-0 text-warning-text" />
      ) : null}
    </>
  );
  const callOut =
    kind === 'notHere' && onCallOut ? (
      <Button
        size="xs"
        variant="ghost"
        className="shrink-0"
        leadingIcon={<PhoneOff aria-hidden />}
        onClick={() => onCallOut(person)}
        data-testid="today-called-out"
      >
        Called out
      </Button>
    ) : null;
  const editTime =
    person.fix && onEditTime ? (
      <Button
        size="xs"
        variant="ghost"
        className="shrink-0"
        leadingIcon={<Clock aria-hidden />}
        onClick={() => onEditTime(person)}
        data-testid="today-edit-time"
        aria-label={`${person.fix.action === 'add' ? 'Clock in' : 'Edit the clock in of'} ${person.name}`}
      >
        {person.fix.action === 'add' ? 'Clock in' : 'Edit time'}
      </Button>
    ) : null;
  return (
    <li className="flex items-center gap-1">
      <div className="min-w-0 flex-1">
        {canOpen ? (
          <Link
            href={routes.timePerson(person.personId)}
            className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            data-testid="today-person"
          >
            {body}
          </Link>
        ) : (
          <div className="flex min-h-11 items-center gap-2.5 px-2 py-1.5" data-testid="today-person">
            {body}
          </div>
        )}
      </div>
      {editTime}
      {callOut}
    </li>
  );
}

function Stat({
  label,
  value,
  tone = 'neutral',
  icon,
}: {
  readonly label: string;
  readonly value: number;
  readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
  readonly icon: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs">
      <span
        className={cn(
          'flex size-10 items-center justify-center rounded-lg',
          tone === 'success'
            ? 'bg-success-subtle text-success-text'
            : tone === 'warning'
              ? 'bg-warning-subtle text-warning-text'
              : tone === 'danger'
                ? 'bg-danger-subtle text-danger-text'
                : 'bg-sunken text-icon',
        )}
      >
        {icon}
      </span>
      <span>
        <span className="block text-2xl font-semibold leading-none text-fg tabular-nums">{value}</span>
        <span className="mt-1 block text-xs text-fg-secondary">{label}</span>
      </span>
    </div>
  );
}

export function TodayView({
  sites,
  canOpenCards,
  canMakeKiosk,
}: {
  readonly sites: readonly TodaySite[];
  readonly canOpenCards: boolean;
  readonly canMakeKiosk: boolean;
}) {
  const router = useRouter();
  const [calling, setCalling] = useState<{ person: TodayPerson; date: string } | null>(null);
  const [editing, setEditing] = useState<FixTarget | null>(null);
  const editTime = (person: TodayPerson) => setEditing(fixTargetOf(person));
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get('site');
  const site = sites.find((entry) => entry.siteId === wanted) ?? sites[0];

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [router]);

  if (!site) {
    return (
      <Panel>
        <Teach
          icon={HardHat}
          title="No sites yet"
          why="Add a site in Settings, and the board shows who is on the floor there."
          actions={<ButtonLink href={routes.settings()}>Open Settings</ButtonLink>}
        />
      </Panel>
    );
  }
  const empty =
    site.counts.scheduled === 0 && site.counts.here + site.counts.onBreak + site.counts.done === 0;
  return (
    <div className="flex flex-col gap-4" data-testid="today-board">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {sites.length > 1 ? (
          <ToggleGroup
            label="Site"
            value={site.siteId}
            onValueChange={(value) => {
              const next = new URLSearchParams(params.toString());
              next.set('site', value);
              router.replace(`${pathname}?${next.toString()}`);
            }}
            options={sites.map((entry) => ({ value: entry.siteId, label: entry.siteName }))}
          />
        ) : (
          <p className="text-sm font-medium text-fg">{site.siteName}</p>
        )}
        <button
          type="button"
          onClick={() => router.refresh()}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-fg-secondary hover:bg-muted hover:text-fg"
        >
          <RefreshCw aria-hidden className="size-3.5" />
          {site.nowText} site time · refreshes every 30 seconds
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="Working now"
          value={site.counts.here}
          tone="success"
          icon={<HardHat aria-hidden className="size-5" />}
        />
        <Stat
          label="On break"
          value={site.counts.onBreak}
          tone={site.counts.onBreak > 0 ? 'warning' : 'neutral'}
          icon={<Coffee aria-hidden className="size-5" />}
        />
        <Stat
          label={`Late past ${site.lateGraceMinutes} minutes`}
          value={site.counts.late}
          tone={site.counts.late > 0 ? 'danger' : 'neutral'}
          icon={<AlarmClock aria-hidden className="size-5" />}
        />
        <Stat
          label="Not here yet"
          value={site.counts.notHereYet}
          icon={<UserX aria-hidden className="size-5" />}
        />
      </div>
      {site.counts.out > 0 ? (
        <p className="-mt-1 flex items-center gap-1.5 text-sm text-fg-secondary">
          <CalendarOff aria-hidden className="size-4" />
          {site.counts.out} {site.counts.out === 1 ? 'person is' : 'people are'} out today.
        </p>
      ) : null}

      {empty ? (
        <Panel>
          <Teach
            size="sm"
            icon={DoorOpen}
            title={`Nobody is scheduled or clocked in at ${site.siteName} today`}
            why="Publish a week on the schedule, and set up a time clock at the door. The board fills in as people clock in."
            actions={
              <>
                <ButtonLink href={routes.schedule(site.siteId)}>Open the schedule</ButtonLink>
                {canMakeKiosk ? (
                  <ButtonLink href={routes.settingsKiosks()} variant="secondary">
                    Set up a time clock
                  </ButtonLink>
                ) : null}
              </>
            }
          />
        </Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {site.areas
            .filter((area) => area.here.length + area.notHere.length + area.done.length > 0)
            .map((area) => (
              <section
                key={area.areaId ?? 'none'}
                className="rounded-xl border border-border-subtle bg-panel shadow-xs"
                data-testid="today-area"
              >
                <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                  <h2 className="flex items-center gap-2 text-base font-semibold text-fg">
                    <span
                      aria-hidden
                      className="size-3 rounded-full"
                      style={{ background: area.color ?? 'var(--color-border-strong)' }}
                    />
                    {area.name}
                  </h2>
                  <span className="text-xs text-fg-secondary tabular-nums">
                    {area.here.length} here · {area.notHere.length} not yet
                  </span>
                </header>
                <div className="flex flex-col gap-3 p-3">
                  {area.here.length > 0 ? (
                    <div>
                      <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        Clocked in
                      </p>
                      <ul>
                        {area.here.map((person) => (
                          <PersonRow
                            key={person.personId}
                            person={person}
                            kind="here"
                            canOpen={canOpenCards}
                            onEditTime={editTime}
                          />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {area.notHere.length > 0 ? (
                    <div>
                      <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        Scheduled, not here yet
                      </p>
                      <ul>
                        {area.notHere.map((person) => (
                          <PersonRow
                            key={person.personId}
                            person={person}
                            kind="notHere"
                            canOpen={canOpenCards}
                            onEditTime={editTime}
                            onCallOut={
                              site.canCallOut
                                ? (item) => setCalling({ person: item, date: site.today })
                                : undefined
                            }
                          />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {area.done.length > 0 ? (
                    <div>
                      <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        Went home
                      </p>
                      <ul>
                        {area.done.map((person) => (
                          <PersonRow
                            key={person.personId}
                            person={person}
                            kind="done"
                            canOpen={canOpenCards}
                          />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {area.here.length === 0 && area.notHere.length === 0 && area.done.length === 0 ? (
                    <p className="px-2 text-sm text-fg-muted">Nobody here today.</p>
                  ) : null}
                </div>
              </section>
            ))}
        </div>
      )}

      {site.out.length > 0 ? (
        <Panel title={`Out today (${site.out.length})`}>
          <p className="mb-2 text-sm text-fg-secondary">
            Scheduled today and not coming: approved time off or called out. They never show as late or a no
            show.
          </p>
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3" data-testid="today-out">
            {site.out.map((person) => (
              <PersonRow key={person.personId} person={person} kind="out" canOpen={canOpenCards} />
            ))}
          </ul>
        </Panel>
      ) : null}

      {site.noShift.length > 0 ? (
        <Panel title={`Here with no shift (${site.noShift.length})`}>
          <p className="mb-2 text-sm text-fg-secondary">
            These people clocked in but are not on the published schedule today. Their time cards will say so.
          </p>
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {site.noShift.map((person) => (
              <PersonRow
                key={person.personId}
                person={person}
                kind="here"
                canOpen={canOpenCards}
                onEditTime={editTime}
              />
            ))}
          </ul>
        </Panel>
      ) : null}
      {editing ? (
        <FixDialog
          target={editing}
          areas={site.areaOptions}
          onClose={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      ) : null}
      {calling ? (
        <CalledOutDialog
          today={calling.date}
          date={calling.date}
          personId={calling.person.personId}
          personName={calling.person.name}
          onClose={() => setCalling(null)}
        />
      ) : null}
    </div>
  );
}

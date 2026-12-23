import 'server-only';
import Link from 'next/link';
import {
  AlarmClock,
  ArrowRight,
  BadgeCheck,
  CalendarDays,
  CalendarOff,
  ListChecks,
  CheckCircle2,
  Circle,
  Clock3,
  Coffee,
  HardHat,
  House,
  Lock,
  LockOpen,
  Smartphone,
  Tablet,
  TrendingUp,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { Badge, ProgressBar } from '@/components/ui';
import { BlockedPage } from '@/features/people/blocked';
import { readHome, type HomeSiteHours } from '@/server/domain/home';
import { pageFor } from '@/server/page';
import { formatDate } from '@/lib/dates';
import { homeSiteTiles } from '@/lib/home-access';
import { hoursText } from '@/lib/time/round';
import { routes } from '@/lib/routes';
import { shortDay } from '@/lib/notices';
import { shortDaysLabel } from '@/lib/plan';

function greeting(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function stepHref(href: string): string {
  return href.startsWith('pulse:') ? routes.settingsApps() : href;
}

/** Worked against scheduled so far, under a site card. Drawn only with the site's hours (DYN-14). */
function SiteHoursBar({
  siteName,
  weekStart,
  hours,
}: {
  readonly siteName: string;
  readonly weekStart: string;
  readonly hours: HomeSiteHours;
}) {
  const { workedMinutes, scheduledSoFarMinutes } = hours;
  const pct =
    scheduledSoFarMinutes > 0 ? (workedMinutes / scheduledSoFarMinutes) * 100 : workedMinutes > 0 ? 100 : 0;
  return (
    <div className="border-t border-border-subtle px-4 py-3">
      <ProgressBar
        value={pct}
        tone={pct > 110 ? 'warning' : 'primary'}
        label={`Worked against scheduled so far at ${siteName}`}
      />
      <p className="mt-1.5 text-xs text-fg-secondary">
        {scheduledSoFarMinutes > 0
          ? `${hoursText(workedMinutes)} worked against ${hoursText(scheduledSoFarMinutes)} scheduled through today, week of ${formatDate(weekStart)}.`
          : `No published shifts yet for the week of ${formatDate(weekStart)}.`}
      </p>
    </div>
  );
}

/** `/` Home (docs/crew/SPEC.md 6.1): each site at a glance, what needs a fix, and the setup checklist. */
export async function HomePage() {
  const { ctx, context, can, locked, access } = await pageFor('/');
  if (locked) return null;
  if (!can('crew:read')) {
    if (can('self')) {
      return (
        <Page title="Home" width="narrow">
          <Panel>
            <div className="flex flex-col items-start gap-3">
              <p className="text-base text-fg">
                Your shifts, your time card and the phone clock are in My work.
              </p>
              <div className="flex flex-wrap gap-2">
                <ButtonLink href={routes.me()}>Open My work</ButtonLink>
                <ButtonLink
                  href={routes.clock()}
                  variant="secondary"
                  icon={<Smartphone aria-hidden className="size-4" />}
                >
                  Phone clock
                </ButtonLink>
              </div>
            </div>
          </Panel>
        </Page>
      );
    }
    return <BlockedPage title="Home" role={access.role} />;
  }
  const home = await readHome(ctx);
  const first = context.user.name.split(' ')[0] ?? '';
  const hour = Number(
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: home.sites[0]?.board.timezone ?? 'America/Chicago',
    }).format(new Date()),
  );
  const showSetup = !home.setupDone && can('settings:manage');
  return (
    <Page
      title={`${greeting(hour)}${first ? `, ${first}` : ''}`}
      icon={<House aria-hidden className="size-6 text-icon" />}
      subtitle={
        home.isLead
          ? 'Your crew today, and anything on their time cards that needs a look.'
          : 'Each site at a glance. Start with anything in amber.'
      }
      actions={
        <>
          {access.linkedPersonId ? (
            <ButtonLink
              href={routes.clock()}
              variant="secondary"
              icon={<Smartphone aria-hidden className="size-4" />}
            >
              Phone clock
            </ButtonLink>
          ) : null}
          <ButtonLink
            href={routes.today()}
            icon={<HardHat aria-hidden className="size-4" />}
            testId="home-open-today"
          >
            Open Today
          </ButtonLink>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {showSetup ? (
          <Panel
            title="Get Crew ready"
            action={
              <Link href={routes.welcome()} className="text-sm font-medium text-fg-link hover:underline">
                Getting started
              </Link>
            }
          >
            <ol className="grid gap-2 md:grid-cols-2 xl:grid-cols-4" data-testid="home-setup">
              {home.steps
                .filter((step) => step.key !== 'crew_connect')
                .map((step, index) => (
                  <li key={step.key}>
                    <Link
                      href={stepHref(step.href)}
                      className={`flex h-full items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted ${step.done ? 'border-border-subtle bg-sunken' : 'border-border-subtle bg-panel'}`}
                    >
                      {step.done ? (
                        <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-success-text" />
                      ) : (
                        <Circle aria-hidden className="mt-0.5 size-5 shrink-0 text-icon" />
                      )}
                      <span>
                        <span
                          className={`block text-sm font-semibold ${step.done ? 'text-fg-secondary line-through' : 'text-fg'}`}
                        >
                          {index + 1}. {step.title}
                        </span>
                        <span className="block text-xs text-fg-secondary">{step.detail}</span>
                      </span>
                    </Link>
                  </li>
                ))}
            </ol>
          </Panel>
        ) : null}

        <div className="grid gap-4 lg:grid-cols-2">
          {home.sites.map((site) => {
            const { board, weekStart } = site;
            // "Hours this week" is time card data: only for a reader with the site's time cards (DYN-14).
            const hours = homeSiteTiles(site).includes('hours') ? site.hours : null;
            return (
              <section
                key={board.siteId}
                className="rounded-xl border border-border-subtle bg-panel shadow-xs"
                data-testid="home-site"
              >
                <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                  <h2 className="text-base font-semibold text-fg">{board.siteName}</h2>
                  <span className="text-xs text-fg-secondary">{board.nowText} site time</span>
                </header>
                <div
                  className={`grid divide-x divide-border-subtle ${hours ? 'grid-cols-3' : 'grid-cols-2'}`}
                >
                  <Link href={routes.today(board.siteId)} className="flex flex-col gap-1 p-4 hover:bg-muted">
                    <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                      <HardHat aria-hidden className="size-3.5" />
                      On site now
                    </span>
                    <span className="text-3xl font-semibold text-fg tabular-nums" data-testid="home-on-site">
                      {board.counts.here + board.counts.onBreak}
                    </span>
                    {board.counts.onBreak > 0 ? (
                      <span className="flex items-center gap-1 text-xs text-warning-text">
                        <Coffee aria-hidden className="size-3" />
                        {board.counts.onBreak} on break
                      </span>
                    ) : (
                      <span className="text-xs text-fg-muted">of {board.counts.scheduled} scheduled</span>
                    )}
                  </Link>
                  <Link href={routes.today(board.siteId)} className="flex flex-col gap-1 p-4 hover:bg-muted">
                    <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                      <AlarmClock aria-hidden className="size-3.5" />
                      Not here yet
                    </span>
                    <span
                      className={`text-3xl font-semibold tabular-nums ${board.counts.late > 0 ? 'text-warning-text' : 'text-fg'}`}
                    >
                      {board.counts.notHereYet}
                    </span>
                    <span
                      className={`text-xs ${board.counts.late > 0 ? 'font-medium text-warning-text' : 'text-fg-muted'}`}
                    >
                      {board.counts.late > 0 ? `${board.counts.late} late` : 'Nobody late'}
                    </span>
                  </Link>
                  {hours ? (
                    <div className="flex flex-col gap-1 p-4" data-testid="home-hours">
                      <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                        <Clock3 aria-hidden className="size-3.5" />
                        Hours this week
                      </span>
                      <span className="text-3xl font-semibold text-fg tabular-nums">
                        {hoursText(hours.workedMinutes)}
                      </span>
                      <span className="text-xs text-fg-muted">
                        of {hoursText(hours.scheduledMinutes)} scheduled
                      </span>
                    </div>
                  ) : null}
                </div>
                {hours ? (
                  <SiteHoursBar siteName={board.siteName} weekStart={weekStart} hours={hours} />
                ) : null}
              </section>
            );
          })}
        </div>

        {home.seesTimeCards ? (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <Wrench aria-hidden className="size-4 text-icon" />
                Needs a fix
                {home.needsFix.total > 0 ? (
                  <Badge tone={home.needsFix.blocking > 0 ? 'warning' : 'neutral'}>
                    {home.needsFix.total}
                  </Badge>
                ) : null}
              </span>
            }
          >
            {home.needsFix.total === 0 ? (
              <p
                className="flex items-center gap-2 text-sm text-fg-secondary"
                data-testid="home-needs-fix-empty"
              >
                <CheckCircle2 aria-hidden className="size-4 text-success-text" />
                Nothing to fix. Every time card in the last two weeks adds up.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle" data-testid="home-needs-fix">
                {home.needsFix.rows.map((row) => (
                  <li key={`${row.personId}${row.workDate}`}>
                    <Link
                      href={routes.timePerson(row.personId, row.workDate)}
                      className="flex items-center gap-3 px-1 py-2.5 hover:bg-muted"
                    >
                      <TriangleAlert
                        aria-hidden
                        className={`size-4 shrink-0 ${row.blocking ? 'text-warning-text' : 'text-icon'}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-fg">{row.name}</span>
                        <span className="block truncate text-xs text-fg-secondary">
                          {formatDate(row.workDate)} · {row.siteName} · {row.labels.join(', ')}
                        </span>
                      </span>
                      <ArrowRight aria-hidden className="size-4 shrink-0 text-icon" />
                    </Link>
                  </li>
                ))}
                {home.needsFix.total > home.needsFix.rows.length ? (
                  <li className="px-1 pt-2.5 text-xs text-fg-secondary">
                    And {home.needsFix.total - home.needsFix.rows.length} more. Missing punches are never
                    guessed: a supervisor adds them with a reason.
                  </li>
                ) : null}
              </ul>
            )}
          </Panel>
        ) : null}

        {home.weeksToApprove.length > 0 ? (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <Lock aria-hidden className="size-4 text-icon" />
                Weeks to approve
                <Badge tone="info">{home.weeksToApprove.length}</Badge>
              </span>
            }
            action={
              <Link href={routes.time()} className="text-sm font-medium text-fg-link hover:underline">
                Open Time
              </Link>
            }
          >
            <ul className="divide-y divide-border-subtle" data-testid="home-weeks-to-approve">
              {home.weeksToApprove.slice(0, 6).map((week) => (
                <li key={`${week.siteId}${week.weekStart}`}>
                  <Link
                    href={routes.time(week.siteId, week.weekStart)}
                    className="flex items-center gap-3 px-1 py-2.5 hover:bg-muted"
                  >
                    {week.reopened ? (
                      <LockOpen aria-hidden className="size-4 shrink-0 text-warning-text" />
                    ) : (
                      <CalendarDays aria-hidden className="size-4 shrink-0 text-icon" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">
                        {week.siteName}, week of {formatDate(week.weekStart)}
                      </span>
                      <span className="block truncate text-xs text-fg-secondary">
                        {week.people} {week.people === 1 ? 'person' : 'people'}
                        {week.reopened ? ' · Reopened by payroll' : ''}
                        {week.blocking > 0
                          ? ` · ${week.blocking === 1 ? '1 card needs a fix first' : `${week.blocking} cards need a fix first`}`
                          : ' · Ready to approve'}
                      </span>
                    </span>
                    {week.blocking > 0 ? (
                      <Badge tone="warning">Fix first</Badge>
                    ) : (
                      <Badge tone="success">Ready</Badge>
                    )}
                    <ArrowRight aria-hidden className="size-4 shrink-0 text-icon" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        {home.timeOffWaiting.count > 0 || home.attendanceWeek ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {home.timeOffWaiting.count > 0 ? (
              <Panel
                title={
                  <span className="flex items-center gap-2">
                    <CalendarOff aria-hidden className="size-4 text-icon" />
                    Time off waiting
                    <Badge tone="warning">{home.timeOffWaiting.count}</Badge>
                  </span>
                }
                action={
                  <Link href={routes.timeOff()} className="text-sm font-medium text-fg-link hover:underline">
                    Decide
                  </Link>
                }
              >
                <ul className="divide-y divide-border-subtle" data-testid="home-time-off">
                  {home.timeOffWaiting.first.map((request) => (
                    <li key={request.id}>
                      <Link
                        href={routes.timeOff()}
                        className="flex items-center gap-3 px-1 py-2.5 hover:bg-muted"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-fg">{request.name}</span>
                          <span className="block truncate text-xs text-fg-secondary">
                            {request.typeName},{' '}
                            {request.startDate === request.endDate
                              ? formatDate(request.startDate)
                              : `${formatDate(request.startDate)} to ${formatDate(request.endDate)}`}
                          </span>
                        </span>
                        <ArrowRight aria-hidden className="size-4 shrink-0 text-icon" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}
            {home.attendanceWeek ? (
              <Panel
                title={
                  <span className="flex items-center gap-2">
                    <ListChecks aria-hidden className="size-4 text-icon" />
                    Attendance, last 14 days
                  </span>
                }
                action={
                  <Link
                    href={routes.attendance()}
                    className="text-sm font-medium text-fg-link hover:underline"
                  >
                    Open Attendance
                  </Link>
                }
              >
                <dl className="grid grid-cols-4 gap-2 text-center" data-testid="home-attendance">
                  {[
                    ['Late', home.attendanceWeek.late, 'text-warning-text'],
                    ['Left early', home.attendanceWeek.earlyOut, 'text-warning-text'],
                    ['No show', home.attendanceWeek.noShow, 'text-danger-text'],
                    ['Called out', home.attendanceWeek.calledOut, 'text-fg'],
                  ].map(([label, value, tone]) => (
                    <div key={label as string} className="rounded-lg bg-sunken px-2 py-2">
                      <dt className="text-xs text-fg-secondary">{label}</dt>
                      <dd
                        className={`text-xl font-semibold tabular-nums ${(value as number) > 0 ? (tone as string) : 'text-fg-muted'}`}
                      >
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Panel>
            ) : null}
          </div>
        ) : null}

        {home.planGaps && home.planGaps.length > 0 ? (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <TrendingUp aria-hidden className="size-4 text-icon" />
                Labor plan, next 3 days
                {home.planGaps.some((day) => day.gap > 0) ? (
                  <Badge tone="danger">
                    {shortDaysLabel(home.planGaps.filter((day) => day.gap > 0).length)}
                  </Badge>
                ) : null}
              </span>
            }
            action={
              <Link href={routes.plan()} className="text-sm font-medium text-fg-link hover:underline">
                Open the plan
              </Link>
            }
          >
            <ul className="divide-y divide-border-subtle" data-testid="home-plan">
              {home.planGaps.map((day) => (
                <li key={`${day.siteId}-${day.date}`}>
                  <Link
                    href={`${routes.plan(day.siteId)}&day=${day.date}`}
                    className="flex items-center gap-3 px-1 py-2.5 hover:bg-muted"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">
                        {shortDay(day.date)}: {Math.abs(day.gap)}{' '}
                        {Math.abs(day.gap) === 1 ? 'person' : 'people'} {day.gap > 0 ? 'short' : 'extra'}
                      </span>
                      <span className="block truncate text-xs text-fg-secondary">
                        {day.siteName} · {day.peopleNeeded} needed, {day.scheduled} scheduled
                      </span>
                    </span>
                    <Badge tone={day.gap > 0 ? 'danger' : 'info'}>{day.gap > 0 ? 'Short' : 'Extra'}</Badge>
                    <ArrowRight aria-hidden className="size-4 shrink-0 text-icon" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        {home.certsEnding && home.certsEnding.count > 0 ? (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <BadgeCheck aria-hidden className="size-4 text-icon" />
                Cards ending in 30 days
                <Badge tone={home.certsEnding.expired > 0 ? 'danger' : 'warning'}>
                  {home.certsEnding.count}
                </Badge>
              </span>
            }
            action={
              <Link
                href={`${routes.skills()}?tab=ending`}
                className="text-sm font-medium text-fg-link hover:underline"
              >
                Open Ending soon
              </Link>
            }
          >
            <ul className="divide-y divide-border-subtle" data-testid="home-certs">
              {home.certsEnding.first.map((card) => (
                <li key={`${card.personId}-${card.typeName}`}>
                  <Link
                    href={`${routes.person(card.personId)}?tab=skills`}
                    className="flex items-center gap-3 px-1 py-2.5 hover:bg-muted"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{card.name}</span>
                      <span className="block truncate text-xs text-fg-secondary">
                        {card.typeName} card {card.status === 'expired' ? 'ended' : 'ends'}{' '}
                        {formatDate(card.expiresOn)}
                      </span>
                    </span>
                    <Badge tone={card.status === 'expired' ? 'danger' : 'warning'}>
                      {card.status === 'expired' ? 'Expired' : 'Ending soon'}
                    </Badge>
                    <ArrowRight aria-hidden className="size-4 shrink-0 text-icon" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-3">
          {[
            {
              href: routes.schedule(),
              icon: CalendarDays,
              title: 'Schedule',
              detail: 'Build and publish the week.',
              show: can('schedule:read'),
            },
            {
              href: routes.settingsKiosks(),
              icon: Tablet,
              title: 'Time clocks',
              detail: 'Tablet links at the door.',
              show: can('kiosk:manage'),
            },
            {
              href: routes.settingsRules(),
              icon: Clock3,
              title: 'Labor rules',
              detail: 'Overtime, rounding and breaks.',
              show: can('punch:edit'),
            },
          ]
            .filter((entry) => entry.show)
            .map((entry) => (
              <Link
                key={entry.href}
                href={entry.href}
                className="flex items-center gap-3 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs transition-colors hover:border-border-strong hover:bg-muted"
              >
                <entry.icon aria-hidden className="size-5 text-icon" />
                <span>
                  <span className="block text-sm font-semibold text-fg">{entry.title}</span>
                  <span className="block text-xs text-fg-secondary">{entry.detail}</span>
                </span>
              </Link>
            ))}
        </div>
      </div>
    </Page>
  );
}

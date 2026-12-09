import 'server-only';
import { CalendarDays, Inbox, LayoutTemplate } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { Teach } from '@/components/crew/teach';
import { BlockedPage } from '@/features/people/blocked';
import { listPersonRecords } from '@/server/domain/people';
import { getScheduleWeek } from '@/server/domain/schedule';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { ScheduleView, type PersonOption } from './schedule-view';
import { readTargetNeeds } from '@/server/domain/skills-reads';
import { readPlanGaps } from '@/server/domain/plan';
import { unavailableByShift } from '@/server/domain/availability';
import { db } from '@/server/db';

export interface ScheduleSearch {
  readonly site?: string;
  readonly week?: string;
  /** "Fill the gap" from the plan: the day and how many open slots to add. */
  readonly fill?: string;
  readonly slots?: string;
}

/** `/schedule` (docs/crew/SPEC.md 6.1): the week grid for one site. */
export async function SchedulePage({ search }: { readonly search: ScheduleSearch }) {
  const { ctx, can, locked, access } = await pageFor('/schedule');
  if (locked) return null;
  if (!can('schedule:read')) return <BlockedPage title="Schedule" role={access.role} />;
  let week;
  try {
    week = await getScheduleWeek(ctx, { siteId: search.site ?? null, week: search.week ?? null });
  } catch {
    return (
      <Page title="Schedule" width="narrow">
        <Panel>
          <Teach
            testId="schedule-no-site"
            icon={CalendarDays}
            title="No site to schedule yet"
            why="Add a site in Settings first. Each site has its own week, time zone and shift templates."
            actions={
              can('settings:manage') ? <ButtonLink href={routes.settings()}>Open Settings</ButtonLink> : null
            }
          />
        </Panel>
      </Page>
    );
  }
  // Everyone who can be put on a shift here: current people of this site, for the pickers.
  const pickable: PersonOption[] = week.canEdit
    ? (await listPersonRecords(ctx, access, { siteId: week.site.id, status: 'current' })).map((person) => ({
        value: person.id,
        label: `${person.preferredName?.trim() || person.firstName} ${person.lastName}`,
        number: person.number,
        areaName: person.usualAreaName,
      }))
    : [];
  // What each shift needs (its own, its area's and its template's), so the cards show it before anyone is put on.
  const needs = await readTargetNeeds(ctx, [
    ...new Set(
      week.shifts.flatMap((shift) => [
        shift.id,
        ...(shift.areaId ? [shift.areaId] : []),
        ...(shift.templateId ? [shift.templateId] : []),
      ]),
    ),
  ]);
  // The labor plan beside the grid: people needed and the gap per day (plan readers only).
  const gaps = can('plan:read') ? await readPlanGaps(ctx, week.site.id, week.dates) : null;
  // Who each shift does not fit (the hours they gave), so the pickers put free people first.
  const unavailable = week.canEdit
    ? await unavailableByShift(
        db,
        ctx.orgId,
        week.site.id,
        week.shifts.filter((shift) => shift.workDate >= week.today),
        pickable.map((person) => person.value),
      )
    : {};
  const slots = Number(search.slots);
  const fill =
    week.canEdit && search.fill && week.dates.includes(search.fill)
      ? { date: search.fill, slots: Number.isInteger(slots) && slots > 0 && slots <= 200 ? slots : 1 }
      : null;
  return (
    <Page
      title="Schedule"
      icon={<CalendarDays aria-hidden className="size-6 text-icon" />}
      subtitle={
        access.role === 'lead'
          ? 'Your crew this week, and the open shifts at your sites.'
          : 'Build the week from your shift templates, then publish it so everyone sees their shifts.'
      }
      width="full"
      actions={
        week.canEdit ? (
          <>
            <ButtonLink
              href={routes.scheduleRequests()}
              variant="secondary"
              icon={<Inbox aria-hidden />}
              testId="schedule-requests-link"
            >
              {week.pendingRequests > 0 ? `Requests (${week.pendingRequests})` : 'Requests'}
            </ButtonLink>
            <ButtonLink
              href={routes.scheduleTemplates()}
              variant="secondary"
              icon={<LayoutTemplate aria-hidden />}
            >
              Templates
            </ButtonLink>
          </>
        ) : null
      }
    >
      <ScheduleView
        week={week}
        pickable={pickable}
        needs={needs}
        canEditNeeds={week.canEdit && can('skills:manage')}
        gaps={gaps}
        fill={fill}
        unavailable={unavailable}
      />
    </Page>
  );
}

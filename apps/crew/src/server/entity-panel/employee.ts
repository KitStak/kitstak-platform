/**
 * The employee panel in Crew (UX-09, T-25): one person with a section from each app that knows them. The
 * person is found by Crew's own people read (`getPerson`: `crew:read`, inside the reader's sites and crew), so
 * a person outside the reader's reach is not found. `resolvePanel` then decides on the server which sections
 * this reader gets (plan, switch, seat, role, site), and a loader runs only for those.
 *
 * Pay comes only from what `getPerson` gave this reader: when it hid pay, the section has nothing to show.
 */
import 'server-only';
import { EMPTY_VALUE } from '@kitstak/ui/text';
import { KIND_LABELS, STATUS_LABELS } from '@/features/people/labels';
import { formatDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { crewAccessFor } from '@/server/domain/access';
import { readPersonAttendance } from '@/server/domain/attendance';
import { getPerson } from '@/server/domain/people';
import { readPersonSchedule } from '@/server/domain/person-schedule';
import { panelSections } from './load';
import { crewRolesAt, type EntityPanelData } from './viewer';

/** How many coming shifts the Schedule section lists. */
const SHIFT_ROWS = 5;

const APP = 'crew' as const;
/** Crew's own sections of the employee panel. */
const OWN = {
  schedule: `${APP}.employee.schedule`,
  attendance: `${APP}.employee.attendance`,
  pay: `${APP}.employee.pay`,
} as const;

/** The panel for one person. */
export const personPanel = scoped(async function personPanel(
  ctx: DomainContext,
  personId: string,
): Promise<EntityPanelData> {
  const { person } = await getPerson(ctx, personId);
  const access = await crewAccessFor(ctx);
  const page = routes.person(person.id);
  const status = STATUS_LABELS[person.status] ?? person.status;
  return {
    subject: { kind: 'employee', name: person.displayName, code: person.number, status },
    sections: await panelSections(
      ctx,
      'employee',
      { scopes: { crew: { site: person.homeSiteId } } },
      crewRolesAt(access, person.homeSiteId),
      {
        'core.employee.overview': async () => ({
          facts: [
            { label: 'Name', value: person.displayName },
            { label: 'Number', value: person.number },
            { label: 'Kind', value: KIND_LABELS[person.kind] ?? person.kind },
            { label: 'Status', value: status },
            { label: 'Home site', value: person.homeSiteName ?? EMPTY_VALUE },
            { label: 'Start date', value: person.startDate ? formatDate(person.startDate) : EMPTY_VALUE },
          ],
        }),
        [OWN.schedule]: async () => {
          const schedule = await readPersonSchedule(ctx, person.id);
          const coming = schedule.weeks
            .flatMap((week) => week.shifts)
            .filter((shift) => shift.workDate >= schedule.today);
          const out = schedule.weeks.flatMap((week) => week.outDays).filter((day) => day >= schedule.today);
          return {
            href: `${page}?tab=schedule`,
            facts: [
              { label: 'Upcoming shifts', value: String(coming.length) },
              ...(out.length > 0 ? [{ label: 'Days out', value: String(out.length) }] : []),
            ],
            rows: coming.slice(0, SHIFT_ROWS).map((shift) => ({
              id: shift.id,
              title: `${formatDate(shift.workDate)} · ${shift.time}`,
              detail: [shift.siteName, shift.areaName, shift.out ? 'Out' : null]
                .filter((part) => part)
                .join(' · '),
            })),
          };
        },
        [OWN.attendance]: async () => {
          const attendance = await readPersonAttendance(ctx, person.id);
          const counts = attendance.counts;
          return {
            href: `${page}?tab=attendance`,
            facts: [
              {
                label: 'Days counted',
                value: `${formatDate(attendance.from)} to ${formatDate(attendance.to)}`,
              },
              { label: 'Late', value: String(counts?.late ?? 0) },
              { label: 'Left early', value: String(counts?.earlyOut ?? 0) },
              { label: 'No call, no show', value: String(counts?.noShow ?? 0) },
              { label: 'Called out', value: String(counts?.calledOut ?? 0) },
            ],
          };
        },
        [OWN.pay]: async () => {
          if (person.payHidden || person.payType === null) return null;
          return {
            href: `${page}?tab=pay`,
            facts: [
              { label: 'Pay type', value: person.payType === 'salary' ? 'Salary' : 'Hourly' },
              { label: 'Overtime exempt', value: person.overtimeExempt ? 'Yes' : 'No' },
              {
                label: 'Wage per hour',
                value: person.wageCents === null ? EMPTY_VALUE : formatCents(person.wageCents),
              },
            ],
          };
        },
      },
    ),
  };
});

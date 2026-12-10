/**
 * Schedule DTOs and the sight rules on them (docs/crew/SPEC.md 3.2), pure so a test can walk them as
 * every role. Builders take the raw rows and a `ScheduleSight`:
 *   * Draft weeks: owner, admin, payroll and supervisors (their sites) only. A lead or a viewer gets
 *     `visible: false` and no shifts.
 *   * A lead sees their crew (people whose lead is the lead's own person, plus anyone on a shift the
 *     lead leads) and the open slots at their sites. A lead with no linked person has no crew.
 *   * Warnings and override reasons are for the people who build the schedule; leads and viewers get
 *     `null` with `detailsHidden: true`.
 * No schedule DTO carries pay, private details or attendance.
 */
import { formatClock } from '@/lib/time/zone';
import { openSlots, paidMinutes, type ScheduleWarning } from '@/lib/schedule';
import type { CrewAccess } from './access';

export interface ScheduleSight {
  /** May build and publish this site's schedule. */
  readonly canDraft: boolean;
  /** May see a week before it is published. */
  readonly seeDraft: boolean;
  /** Set for a lead: whose crew they see. `undefined` for every other role. */
  readonly leadPersonId?: string | null;
  /** For a lead: may see this site's open slots. */
  readonly openSlotsVisible: boolean;
}

/** The sight a reader has on one site's schedule. `inScope` is the supervisor or lead site check. */
export function scheduleSight(
  access: CrewAccess,
  inScope: boolean,
  can: { readonly draft: boolean },
): ScheduleSight {
  const builder = can.draft && inScope;
  if (access.role === 'lead')
    return {
      canDraft: false,
      seeDraft: false,
      leadPersonId: access.linkedPersonId,
      openSlotsVisible: inScope,
    };
  return { canDraft: builder, seeDraft: builder, openSlotsVisible: true };
}

export interface RawShift {
  readonly id: string;
  readonly version: number;
  readonly siteId: string;
  readonly workDate: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly unpaidBreakMinutes: number;
  readonly headcount: number;
  readonly areaId: string | null;
  readonly areaName: string | null;
  readonly templateId: string | null;
  readonly templateCode: string | null;
  readonly templateName: string | null;
  readonly color: string | null;
  readonly status: string;
  readonly note: string | null;
  readonly leadPersonId: string | null;
}

export interface RawAssignment {
  readonly id: string;
  readonly shiftId: string;
  readonly personId: string;
  readonly overrideReason: string | null;
}

export interface RawPerson {
  readonly id: string;
  readonly number: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly preferredName: string | null;
  readonly kind: string;
  readonly status: string;
  readonly homeSiteId: string;
  readonly usualAreaId: string | null;
  readonly usualAreaName: string | null;
  readonly leadPersonId: string | null;
}

export interface AssignmentDto {
  readonly id: string;
  readonly personId: string;
  readonly personName: string;
  readonly personNumber: string;
  readonly warnings: readonly ScheduleWarning[] | null;
  readonly overrideReason: string | null;
}

export interface ShiftDto {
  readonly id: string;
  readonly version: number;
  readonly workDate: string;
  readonly startAt: string;
  readonly endAt: string;
  /** `6:00 AM to 2:30 PM` in the site zone. */
  readonly timeLabel: string;
  readonly unpaidBreakMinutes: number;
  readonly paidMinutes: number;
  readonly headcount: number;
  /** Open slots; 0 for a lead outside their sites. */
  readonly openSlots: number;
  readonly areaId: string | null;
  readonly areaName: string | null;
  readonly templateId: string | null;
  readonly templateCode: string | null;
  readonly templateName: string | null;
  readonly color: string | null;
  readonly status: string;
  readonly note: string | null;
  readonly leadPersonId: string | null;
  readonly assignments: readonly AssignmentDto[];
}

export interface GridPersonDto {
  readonly id: string;
  readonly name: string;
  readonly number: string;
  readonly kind: string;
  readonly status: string;
  readonly areaId: string | null;
  readonly areaName: string | null;
  /** Paid minutes scheduled for them at this site this week. */
  readonly minutes: number;
}

export interface DayTotalDto {
  readonly date: string;
  readonly minutes: number;
  readonly people: number;
  readonly openSlots: number;
}

export interface WeekState {
  readonly exists: boolean;
  readonly status: 'draft' | 'published';
  readonly version: number;
  readonly publishCount: number;
  readonly publishedAt: Date | null;
  readonly changedSincePublish: boolean;
}

export interface ScheduleWeekBody {
  readonly visible: boolean;
  readonly canEdit: boolean;
  readonly detailsHidden: boolean;
  readonly shifts: readonly ShiftDto[];
  readonly people: readonly GridPersonDto[];
  readonly days: readonly DayTotalDto[];
}

export function personName(person: Pick<RawPerson, 'firstName' | 'lastName' | 'preferredName'>): string {
  return `${person.preferredName?.trim() || person.firstName} ${person.lastName}`.trim();
}

/**
 * Whom a lead sees on which date (SPEC 3.2): their crew every day, plus anyone assigned on that date
 * to a shift they lead.
 */
export function leadCrew(
  leadPersonId: string | null | undefined,
  people: readonly RawPerson[],
  shifts: readonly RawShift[],
  assignments: readonly RawAssignment[],
): (personId: string, date: string) => boolean {
  if (!leadPersonId) return () => false;
  const crew = new Set(
    people.filter((person) => person.leadPersonId === leadPersonId).map((person) => person.id),
  );
  const led = new Map(
    shifts.filter((shift) => shift.leadPersonId === leadPersonId).map((shift) => [shift.id, shift.workDate]),
  );
  const onDate = new Set(
    assignments.flatMap((assignment) =>
      led.has(assignment.shiftId) ? [`${assignment.personId}|${led.get(assignment.shiftId)}`] : [],
    ),
  );
  return (personId, date) => crew.has(personId) || onDate.has(`${personId}|${date}`);
}

export interface WeekInput {
  readonly timezone: string;
  readonly dates: readonly string[];
  readonly state: WeekState;
  readonly shifts: readonly RawShift[];
  readonly assignments: readonly RawAssignment[];
  /** People shown as rows (home site here, or on a shift here this week). */
  readonly people: readonly RawPerson[];
  /** Live warnings per assignment id. */
  readonly warnings: ReadonlyMap<string, readonly ScheduleWarning[]>;
}

/** The week grid as one reader may see it. */
export function toWeekBody(input: WeekInput, sight: ScheduleSight): ScheduleWeekBody {
  const isLead = sight.leadPersonId !== undefined;
  const visible = input.state.status === 'published' || sight.seeDraft;
  const detailsHidden = !sight.canDraft;
  if (!visible)
    return {
      visible: false,
      canEdit: false,
      detailsHidden,
      shifts: [],
      people: [],
      days: input.dates.map((date) => ({ date, minutes: 0, people: 0, openSlots: 0 })),
    };

  const crew = isLead ? leadCrew(sight.leadPersonId, input.people, input.shifts, input.assignments) : null;
  const seen = (personId: string, date: string) => crew === null || crew(personId, date);
  const personBy = new Map(input.people.map((person) => [person.id, person]));
  const byShift = new Map<string, RawAssignment[]>();
  for (const assignment of input.assignments)
    byShift.set(assignment.shiftId, [...(byShift.get(assignment.shiftId) ?? []), assignment]);

  const shifts: ShiftDto[] = [];
  const minutesBy = new Map<string, number>();
  for (const shift of input.shifts) {
    const all = byShift.get(shift.id) ?? [];
    const paid = paidMinutes(shift.startAt, shift.endAt, shift.unpaidBreakMinutes);
    const shown = all.filter((assignment) => seen(assignment.personId, shift.workDate));
    if (shift.status === 'active')
      for (const assignment of shown)
        minutesBy.set(assignment.personId, (minutesBy.get(assignment.personId) ?? 0) + paid);
    const open =
      shift.status === 'active' && sight.openSlotsVisible ? openSlots(shift.headcount, all.length) : 0;
    if (isLead && shown.length === 0 && open === 0) continue;
    shifts.push({
      id: shift.id,
      version: shift.version,
      workDate: shift.workDate,
      startAt: shift.startAt.toISOString(),
      endAt: shift.endAt.toISOString(),
      timeLabel: `${formatClock(shift.startAt, input.timezone)} to ${formatClock(shift.endAt, input.timezone)}`,
      unpaidBreakMinutes: shift.unpaidBreakMinutes,
      paidMinutes: paid,
      headcount: shift.headcount,
      openSlots: open,
      areaId: shift.areaId,
      areaName: shift.areaName,
      templateId: shift.templateId,
      templateCode: shift.templateCode,
      templateName: shift.templateName,
      color: shift.color,
      status: shift.status,
      note: detailsHidden ? null : shift.note,
      leadPersonId: shift.leadPersonId,
      assignments: shown.map((assignment) => {
        const person = personBy.get(assignment.personId);
        return {
          id: assignment.id,
          personId: assignment.personId,
          personName: person ? personName(person) : 'Someone',
          personNumber: person?.number ?? '',
          warnings: detailsHidden ? null : (input.warnings.get(assignment.id) ?? []),
          overrideReason: detailsHidden ? null : assignment.overrideReason,
        };
      }),
    });
  }

  const people: GridPersonDto[] = input.people
    .filter((person) => input.dates.some((date) => seen(person.id, date)))
    .map((person) => ({
      id: person.id,
      name: personName(person),
      number: person.number,
      kind: person.kind,
      status: person.status,
      areaId: person.usualAreaId,
      areaName: person.usualAreaName,
      minutes: minutesBy.get(person.id) ?? 0,
    }))
    .sort((a, b) => (a.areaName ?? '￿').localeCompare(b.areaName ?? '￿') || a.name.localeCompare(b.name));

  const days: DayTotalDto[] = input.dates.map((date) => {
    const today = shifts.filter((shift) => shift.workDate === date && shift.status === 'active');
    const ids = new Set(today.flatMap((shift) => shift.assignments.map((assignment) => assignment.personId)));
    return {
      date,
      minutes: today.reduce((sum, shift) => sum + shift.paidMinutes * shift.assignments.length, 0),
      people: ids.size,
      openSlots: today.reduce((sum, shift) => sum + shift.openSlots, 0),
    };
  });

  return { visible: true, canEdit: sight.canDraft, detailsHidden, shifts, people, days };
}

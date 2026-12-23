/**
 * Reading a time card (docs/crew/SPEC.md 6.1 `/time/[personId]`, `/me`): one person's week, day by
 * day, with every punch (real and rounded time), segments with area and job, breaks, the overtime
 * split with "How we got this", and the exceptions. Readers: owner, admin, payroll, supervisors of
 * the person's site and the person's lead (read only), and the person themself (`self:read`).
 * Viewers do not see punches (3.2). No pay field is ever here.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewAtSite, crewForAction } from '@kitstak/crew-bridge';
import { and, asc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, kioskDevices, people, punchEdits, punches, sites } from '@/server/db/schema';
import { forbidden, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { EXCEPTION_LABELS, isBlocking, type TimeException } from '@/lib/time/card';
import { PUNCH_LABELS } from '@/lib/time/edits';
import { describeRules } from '@/lib/time/presets';
import { formatClock, wallClock, weekDates } from '@/lib/time/zone';
import { sumDayHours100 } from '@/lib/time/hours';
import { canManageOwnRecord, crewAccessFor } from './access';
import { approvalForDay } from './approvals';
import { editHistory, type EditHistoryEntry } from './punch-edits';
import { siteInScope } from './people';
import { isUuid, todayInZone, type DomainContext } from './_shared';
import { personName } from './schedule-dto';
import { clockStatus } from './punches';
import { computeWeekCard, personWeekBasis } from './time-cards';

export { PUNCH_LABELS };

export const SOURCE_LABELS: Readonly<Record<string, string>> = {
  kiosk: 'Time clock',
  phone: 'Phone',
  web: 'Web',
  import: 'File',
  edit: 'Fix',
  system: 'Crew',
  sample: 'Sample',
};

export interface CardPunchDto {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly time: string;
  readonly roundedTime: string | null;
  readonly breakKind: string | null;
  readonly areaName: string | null;
  readonly source: string;
  readonly deviceName: string | null;
  readonly queued: boolean;
  readonly verified: boolean;
  readonly insideFence: boolean | null;
  readonly fenceDistanceM: number | null;
  readonly flags: readonly string[];
  readonly superseded: boolean;
  readonly hasPhoto: boolean;
  /** For a fixed punch: who changed or removed it, when and why. */
  readonly fixedNote: string | null;
  /** A punch a supervisor made with a fix. */
  readonly fromFix: boolean;
  /** `HH:MM` on the site clock, for the fix form. */
  readonly clock24: string;
  readonly areaId: string | null;
  /** True when the time is on the day after the work date (a night shift). */
  readonly nextDay: boolean;
}

export interface CardSegmentDto {
  readonly kind: 'work' | 'paid_break' | 'unpaid_break';
  readonly start: string;
  readonly end: string;
  readonly minutes: number;
  readonly areaName: string | null;
}

export interface CardDayDto {
  readonly date: string;
  readonly punches: readonly CardPunchDto[];
  readonly segments: readonly CardSegmentDto[];
  readonly workedMinutes: number;
  readonly paidBreakMinutes: number;
  readonly unpaidBreakMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly exceptions: readonly {
    readonly code: TimeException;
    readonly label: string;
    readonly blocking: boolean;
  }[];
  readonly breakChecks: readonly string[];
  readonly why: readonly string[];
  readonly edits: number;
  /** The person is still on this shift: no clock out yet is not a mistake. */
  readonly inProgress: boolean;
}

export interface TimeCardDto {
  readonly person: {
    readonly id: string;
    readonly name: string;
    readonly number: string;
    readonly siteName: string;
  };
  readonly weekStart: string;
  readonly weekDates: readonly string[];
  readonly today: string;
  readonly timezone: string;
  readonly days: readonly CardDayDto[];
  readonly workedMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly blocking: number;
  readonly rules: readonly string[];
  readonly self: boolean;
  /** Hundredths of an hour, each day converted once and then added (SPEC 4.1): the same totals as the timesheet and the payroll file. */
  readonly hours100: {
    readonly worked: number;
    readonly regular: number;
    readonly overtime: number;
    readonly doubleTime: number;
  };
  /** The site week is approved: the card is locked. */
  readonly locked: { readonly approvedBy: string; readonly approvedAt: string } | null;
  readonly canFix: boolean;
  readonly history: readonly EditHistoryEntry[];
  readonly areas: readonly { readonly id: string; readonly name: string }[];
  readonly homeSiteId: string;
}

async function canReadPerson(
  ctx: DomainContext,
  person: { readonly id: string; readonly homeSiteId: string; readonly leadPersonId: string | null },
): Promise<boolean> {
  const reader = await crewAccessFor(ctx);
  if (reader.linkedPersonId === person.id) return true;
  const access = crewAtSite(reader, person.homeSiteId);
  if (access.siteIds && !access.siteIds.includes(person.homeSiteId)) return false;
  if (access.role === 'lead')
    return Boolean(access.linkedPersonId) && person.leadPersonId === access.linkedPersonId;
  return crewAllows(ctx, access, 'hours:approve') || crewAllows(ctx, access, 'punch:edit');
}

export const readTimeCard = scoped(async function readTimeCard(
  ctx: DomainContext,
  personId: string,
  week?: string | null,
): Promise<TimeCardDto> {
  if (!isUuid(personId)) throw notFound('That person');
  const [person] = await db
    .select({
      id: people.id,
      number: people.number,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      homeSiteId: people.homeSiteId,
      leadPersonId: people.leadPersonId,
      siteName: sites.name,
      timezone: sites.timezone,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId), isNull(people.deletedAt)));
  if (!person) throw notFound('That person');
  if (!(await canReadPerson(ctx, person)))
    throw forbidden('Your Crew role does not show time cards for this person.');
  const reader = await crewAccessFor(ctx);
  const access = crewAtSite(crewForAction(reader, 'punch:edit'), person.homeSiteId);
  const today = todayInZone(person.timezone);
  const basis = await personWeekBasis(db, ctx.orgId, personId, week && isRealDate(week) ? week : today);
  if (!basis) throw notFound('That person');
  const { card, rules, punches: live } = await computeWeekCard(db, ctx.orgId, basis);
  const end = addDays(basis.weekStart, 7);
  const [all, areaRows, edits, history, locked] = await Promise.all([
    db
      .select()
      .from(punches)
      .where(
        and(
          eq(punches.orgId, ctx.orgId),
          eq(punches.personId, personId),
          gte(punches.workDate, basis.weekStart),
          lt(punches.workDate, end),
        ),
      )
      .orderBy(asc(punches.punchedAt)),
    db
      .select({ id: areas.id, name: areas.name, siteId: areas.siteId })
      .from(areas)
      .where(and(eq(areas.orgId, ctx.orgId), isNull(areas.deletedAt))),
    db
      .select({ workDate: punchEdits.workDate })
      .from(punchEdits)
      .where(
        and(
          eq(punchEdits.orgId, ctx.orgId),
          eq(punchEdits.personId, personId),
          gte(punchEdits.workDate, basis.weekStart),
          lt(punchEdits.workDate, end),
        ),
      ),
    editHistory(ctx.orgId, personId, basis.weekStart),
    approvalForDay(ctx.orgId, basis.homeSiteId, basis.weekStart),
  ]);
  const fixedBy = new Map(
    history.filter((entry) => entry.oldPunchId).map((entry) => [entry.oldPunchId!, entry]),
  );
  const madeByFix = new Set(
    history.map((entry) => entry.newPunchId).filter((id): id is string => Boolean(id)),
  );
  const deviceIds = [...new Set(all.map((row) => row.deviceId).filter((id): id is string => Boolean(id)))];
  const devices =
    deviceIds.length > 0
      ? await db
          .select({ id: kioskDevices.id, name: kioskDevices.name })
          .from(kioskDevices)
          .where(and(eq(kioskDevices.orgId, ctx.orgId), inArray(kioskDevices.id, deviceIds)))
      : [];
  const areaName = new Map(areaRows.map((row) => [row.id, row.name]));
  const deviceName = new Map(devices.map((row) => [row.id, row.name]));
  const tz = basis.timezone;
  const roundedById = new Map<string, Date>();
  for (const day of card.days) for (const [id, at] of day.rounded) roundedById.set(id, at);
  const liveIds = new Set(live.map((row) => row.id));
  const status = await clockStatus(db, ctx.orgId, personId);
  const openDate = status.state === 'off' ? null : status.workDate;
  const days: CardDayDto[] = card.days.map((day) => ({
    date: day.workDate,
    punches: all
      .filter((row) => row.workDate === day.workDate)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        label:
          row.kind === 'break_start'
            ? row.breakKind === 'rest'
              ? 'Start rest break'
              : 'Start meal break'
            : (PUNCH_LABELS[row.kind] ?? row.kind),
        time: formatClock(row.punchedAt, tz),
        roundedTime: roundedById.has(row.id) ? formatClock(roundedById.get(row.id)!, tz) : null,
        breakKind: row.breakKind,
        areaName: row.areaId ? (areaName.get(row.areaId) ?? null) : null,
        source: SOURCE_LABELS[row.source] ?? row.source,
        deviceName: row.deviceId ? (deviceName.get(row.deviceId) ?? null) : null,
        queued: row.queued,
        verified: row.verified,
        insideFence: row.insideFence,
        fenceDistanceM: row.fenceDistanceM,
        flags: row.flags,
        superseded: !liveIds.has(row.id),
        hasPhoto: Boolean(row.photoId),
        fixedNote: fixedBy.has(row.id)
          ? `${fixedBy.get(row.id)!.kindLabel} by ${fixedBy.get(row.id)!.editedBy}: ${fixedBy.get(row.id)!.reasonLabel}. ${fixedBy.get(row.id)!.reason}`
          : null,
        fromFix: madeByFix.has(row.id),
        clock24: (() => {
          const wall = wallClock(row.punchedAt, tz);
          return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`;
        })(),
        areaId: row.areaId,
        nextDay: wallClock(row.punchedAt, tz).date > day.workDate,
      })),
    segments: day.segments.map((segment) => ({
      kind: segment.kind,
      start: formatClock(segment.startAt, tz),
      end: formatClock(segment.endAt, tz),
      minutes: Math.round(segment.seconds / 60),
      areaName: segment.areaId ? (areaName.get(segment.areaId) ?? null) : null,
    })),
    workedMinutes: day.workedMinutes,
    paidBreakMinutes: day.paidBreakMinutes,
    unpaidBreakMinutes: day.unpaidBreakMinutes,
    regularMinutes: day.regularMinutes,
    otMinutes: day.otMinutes,
    dtMinutes: day.dtMinutes,
    exceptions: day.exceptions
      .filter(
        (code) => !(day.workDate === openDate && (code === 'missing_out' || code === 'missing_break_end')),
      )
      .map((code) => ({ code, label: EXCEPTION_LABELS[code], blocking: isBlocking(code) })),
    breakChecks: day.breakChecks.map((check) => check.text),
    why: day.why,
    edits: edits.filter((edit) => edit.workDate === day.workDate).length,
    inProgress: day.workDate === openDate,
  }));
  return {
    person: { id: person.id, name: personName(person), number: person.number, siteName: person.siteName },
    weekStart: basis.weekStart,
    weekDates: weekDates(basis.weekStart),
    today,
    timezone: tz,
    days,
    workedMinutes: card.workedMinutes,
    regularMinutes: card.regularMinutes,
    otMinutes: card.otMinutes,
    dtMinutes: card.dtMinutes,
    blocking: card.days.filter((day) => day.workDate !== openDate && day.exceptions.some(isBlocking)).length,
    rules: describeRules(rules),
    self: reader.linkedPersonId === person.id,
    hours100: (() => {
      // Worked is the sum of the three buckets, each day converted once: the timesheet and file total.
      const regular = sumDayHours100(card.days.map((day) => day.regularMinutes));
      const overtime = sumDayHours100(card.days.map((day) => day.otMinutes));
      const doubleTime = sumDayHours100(card.days.map((day) => day.dtMinutes));
      return { worked: regular + overtime + doubleTime, regular, overtime, doubleTime };
    })(),
    locked: locked ? { approvedBy: locked.approvedBy, approvedAt: locked.approvedAt } : null,
    canFix:
      !locked &&
      crewAllows(ctx, access, 'punch:edit') &&
      siteInScope(access, person.homeSiteId) &&
      (reader.linkedPersonId !== person.id || canManageOwnRecord(reader, 'punch:edit', person.homeSiteId)),
    history,
    areas: areaRows
      .filter((row) => row.siteId === person.homeSiteId)
      .map((row) => ({ id: row.id, name: row.name })),
    homeSiteId: person.homeSiteId,
  };
});

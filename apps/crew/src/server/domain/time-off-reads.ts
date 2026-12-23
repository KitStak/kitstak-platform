/**
 * What the time off screens read (docs/crew/SPEC.md 6.1 `/time-off`, `/people/[id]` Time off tab, `/me`):
 * requests waiting (with the work days, the balance before and after, and the shifts approval would
 * clear), a calendar of who is out by site, the balances table, recent decisions, one person's requests,
 * balances and ledger, and my own. Sight (3.2): type and reason for owner, admin, payroll and supervisors
 * (their sites); a lead or a viewer never reads these (the today board shows them "Out" only).
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewForAction } from '@kitstak/crew-bridge';
import { and, asc, desc, eq, gte, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, sites, timeOffRequests, timeOffTypes } from '@/server/db/schema';
import { forbidden, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { LEDGER_REASON_LABELS, type LedgerReason, type TimeOffStatus } from '@/lib/time-off';
import { formatClock } from '@/lib/time/zone';
import { crewAccessFor, requireCrew, requireSelf, type CrewAccess } from './access';
import { personName } from './schedule-dto';
import {
  ledgerOf,
  listBalanceImports,
  toTypeDto,
  type BalanceImportDto,
  type TimeOffTypeDto,
} from './time-off-balances';
import {
  approvedWeeksIn,
  balancesFor,
  ensureTimeOffTypes,
  personBasis,
  shiftsToClear,
} from './time-off-core';
import { requestsOf, type ClearShiftDto } from './time-off';
import { nameOr, userNames } from './week-hours';
import { isUuid, todayInZone, type DomainContext } from './_shared';

export interface TimeOffRequestDto {
  readonly id: string;
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly siteName: string;
  readonly typeId: string;
  readonly typeName: string;
  readonly typeCode: string;
  readonly color: string | null;
  readonly usesBalance: boolean;
  readonly startDate: string;
  readonly endDate: string;
  readonly minutesPerDay: number | null;
  readonly days: readonly { readonly date: string; readonly minutes: number }[];
  readonly totalMinutes: number;
  readonly status: TimeOffStatus;
  readonly reason: string | null;
  readonly declineReason: string | null;
  readonly askedAt: string;
  readonly askedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly clearedShifts: number;
  readonly version: number;
}

export interface PendingDto extends TimeOffRequestDto {
  readonly balanceBefore: number | null;
  readonly balanceAfter: number | null;
  readonly shifts: readonly ClearShiftDto[];
  readonly lockedWeeks: readonly string[];
  readonly overlapsWith: number;
}

export interface CalendarRow {
  readonly personId: string;
  readonly name: string;
  readonly cells: readonly ({
    readonly typeName: string;
    readonly color: string | null;
    readonly minutes: number;
    readonly status: 'approved' | 'pending';
  } | null)[];
}

export interface TimeOffPageDto {
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly siteId: string | null;
  readonly today: string;
  readonly types: readonly TimeOffTypeDto[];
  readonly pending: readonly PendingDto[];
  readonly calendar: {
    readonly from: string;
    readonly dates: readonly string[];
    readonly rows: readonly CalendarRow[];
    readonly outByDate: readonly number[];
  };
  readonly balances: {
    readonly types: readonly TimeOffTypeDto[];
    readonly rows: readonly {
      readonly personId: string;
      readonly name: string;
      readonly number: string;
      readonly kind: string;
      readonly minutes: Readonly<Record<string, number>>;
    }[];
  };
  readonly recent: readonly TimeOffRequestDto[];
  readonly people: readonly { readonly id: string; readonly name: string; readonly number: string }[];
  readonly imports: readonly BalanceImportDto[];
  readonly can: { readonly decide: boolean; readonly balance: boolean; readonly types: boolean };
}

const siteAllowed = (access: CrewAccess, siteId: string) =>
  !access.siteIds || access.siteIds.includes(siteId);
export const CALENDAR_DAYS = 14;

type JoinedRow = {
  request: typeof timeOffRequests.$inferSelect;
  typeName: string;
  typeCode: string;
  color: string | null;
  usesBalance: boolean;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  number: string;
  siteName: string;
};

function toRequestDto(row: JoinedRow, names: ReadonlyMap<string, string>): TimeOffRequestDto {
  const r = row.request;
  return {
    id: r.id,
    personId: r.personId,
    name: personName(row),
    number: row.number,
    siteName: row.siteName,
    typeId: r.typeId,
    typeName: row.typeName,
    typeCode: row.typeCode,
    color: row.color,
    usesBalance: row.usesBalance,
    startDate: r.startDate,
    endDate: r.endDate,
    minutesPerDay: r.minutesPerDay,
    days: (r.days ?? []).map((day) => ({ date: day.date, minutes: day.minutes })),
    totalMinutes: r.totalMinutes,
    status: r.status as TimeOffStatus,
    reason: r.reason,
    declineReason: r.declineReason,
    askedAt: r.createdAt.toISOString(),
    askedBy: r.requestedBy ? nameOr(names, r.requestedBy) : null,
    decidedBy: r.decidedBy ? nameOr(names, r.decidedBy) : r.cancelledBy ? nameOr(names, r.cancelledBy) : null,
    decidedAt: (r.decidedAt ?? r.cancelledAt)?.toISOString() ?? null,
    clearedShifts: r.clearedShifts,
    version: r.version,
  };
}

const joined = () =>
  db
    .select({
      request: timeOffRequests,
      typeName: timeOffTypes.name,
      typeCode: timeOffTypes.code,
      color: timeOffTypes.color,
      usesBalance: timeOffTypes.usesBalance,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      number: people.number,
      siteName: sites.name,
      homeSiteId: people.homeSiteId,
    })
    .from(timeOffRequests)
    .innerJoin(
      timeOffTypes,
      and(eq(timeOffTypes.orgId, timeOffRequests.orgId), eq(timeOffTypes.id, timeOffRequests.typeId)),
    )
    .innerJoin(people, and(eq(people.orgId, timeOffRequests.orgId), eq(people.id, timeOffRequests.personId)))
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)));

export const readTimeOffPage = scoped(async function readTimeOffPage(
  ctx: DomainContext,
  filters: { readonly siteId?: string | null; readonly from?: string | null } = {},
): Promise<TimeOffPageDto> {
  const access = await requireCrew(ctx, 'timeoff:decide');
  const siteRows = await db
    .select({ id: sites.id, name: sites.name, timezone: sites.timezone, isDefault: sites.isDefault })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  const siteList = siteRows
    .filter((site) => siteAllowed(access, site.id))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const siteId =
    filters.siteId && siteList.some((site) => site.id === filters.siteId) ? filters.siteId : null;
  const scopeIds = siteId ? [siteId] : siteList.map((site) => site.id);
  const today = todayInZone(
    siteList.find((site) => site.id === siteId)?.timezone ?? siteList[0]?.timezone ?? 'UTC',
  );
  const types = await ensureTimeOffTypes(db, ctx.orgId);
  const typeDtos = types.map(toTypeDto);
  const peopleRows =
    scopeIds.length > 0
      ? await db
          .select({
            id: people.id,
            firstName: people.firstName,
            lastName: people.lastName,
            preferredName: people.preferredName,
            number: people.number,
            kind: people.kind,
          })
          .from(people)
          .where(
            and(
              eq(people.orgId, ctx.orgId),
              isNull(people.deletedAt),
              ne(people.status, 'ended'),
              inArray(people.homeSiteId, scopeIds),
            ),
          )
          .orderBy(asc(people.lastName), asc(people.firstName))
      : [];
  const ids = peopleRows.map((row) => row.id);
  const from = isRealDate(filters.from) ? filters.from : today;
  const to = addDays(from, CALENDAR_DAYS - 1);
  const requestRows =
    ids.length > 0
      ? await joined()
          .where(and(eq(timeOffRequests.orgId, ctx.orgId), inArray(timeOffRequests.personId, ids)))
          .orderBy(asc(timeOffRequests.startDate))
      : [];
  const names = await userNames(
    db,
    requestRows.flatMap((row) => [row.request.requestedBy, row.request.decidedBy, row.request.cancelledBy]),
  );
  const balances = await balancesFor(db, ctx.orgId, ids);

  const pending: PendingDto[] = [];
  for (const row of requestRows.filter((entry) => entry.request.status === 'pending')) {
    const person = await personBasis(db, ctx.orgId, row.request.personId);
    if (!person) continue;
    const before = row.usesBalance ? (balances.get(person.id)?.get(row.request.typeId) ?? 0) : null;
    const shifts = await shiftsToClear(
      db,
      ctx.orgId,
      person,
      row.request.startDate,
      row.request.endDate,
      today,
    );
    pending.push({
      ...toRequestDto(row, names),
      balanceBefore: before,
      balanceAfter: before === null ? null : before - row.request.totalMinutes,
      shifts: shifts.map((shift) => ({
        shiftId: shift.shiftId,
        assignmentId: shift.assignmentId,
        workDate: shift.workDate,
        time: `${formatClock(shift.startAt, person.timezone)} to ${formatClock(shift.endAt, person.timezone)}`,
      })),
      lockedWeeks: await approvedWeeksIn(db, ctx.orgId, person, row.request.startDate, row.request.endDate),
      overlapsWith: requestRows.filter(
        (other) =>
          other.request.status === 'approved' &&
          other.request.personId !== row.request.personId &&
          other.request.startDate <= row.request.endDate &&
          row.request.startDate <= other.request.endDate &&
          other.homeSiteId === person.homeSiteId,
      ).length,
    });
  }

  const dates = Array.from({ length: CALENDAR_DAYS }, (_, index) => addDays(from, index));
  const inRange = requestRows.filter(
    (row) =>
      (row.request.status === 'approved' || row.request.status === 'pending') &&
      row.request.startDate <= to &&
      row.request.endDate >= from,
  );
  const calendarPeople = [...new Set(inRange.map((row) => row.request.personId))];
  const calendarRows: CalendarRow[] = calendarPeople
    .map((personId) => {
      const mine = inRange.filter((row) => row.request.personId === personId);
      return {
        personId,
        name: personName(mine[0]!),
        cells: dates.map((date) => {
          const hit = mine.find((row) => row.request.startDate <= date && row.request.endDate >= date);
          if (!hit) return null;
          const day = (hit.request.days ?? []).find((entry) => entry.date === date);
          return {
            typeName: hit.typeName,
            color: hit.color,
            minutes: day?.minutes ?? 0,
            status: hit.request.status as 'approved' | 'pending',
          };
        }),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const outByDate = dates.map(
    (_, index) =>
      calendarRows.filter(
        (row) => row.cells[index]?.status === 'approved' && (row.cells[index]?.minutes ?? 0) > 0,
      ).length,
  );

  const balanceTypes = typeDtos.filter((type) => type.usesBalance);
  const recentSince = addDays(today, -30);
  const recent = requestRows
    .filter(
      (row) =>
        row.request.status !== 'pending' &&
        (row.request.decidedAt ?? row.request.cancelledAt ?? row.request.updatedAt)
          .toISOString()
          .slice(0, 10) >= recentSince,
    )
    .sort(
      (a, b) =>
        (b.request.decidedAt ?? b.request.updatedAt).getTime() -
        (a.request.decidedAt ?? a.request.updatedAt).getTime(),
    )
    .slice(0, 40)
    .map((row) => toRequestDto(row, names));
  const canBalance = crewAllows(ctx, access, 'timeoff:balance');
  return {
    sites: siteList.map((site) => ({ id: site.id, name: site.name })),
    siteId,
    today,
    types: typeDtos,
    pending,
    calendar: { from, dates, rows: calendarRows, outByDate },
    balances: {
      types: balanceTypes,
      rows: peopleRows
        .filter((row) => row.kind === 'employee' || balances.has(row.id))
        .map((row) => ({
          personId: row.id,
          name: personName(row),
          number: row.number,
          kind: row.kind,
          minutes: Object.fromEntries(
            balanceTypes.map((type) => [type.id, balances.get(row.id)?.get(type.id) ?? 0]),
          ),
        })),
    },
    recent,
    people: peopleRows.map((row) => ({ id: row.id, name: personName(row), number: row.number })),
    imports: canBalance ? await listBalanceImports(ctx) : [],
    can: { decide: true, balance: canBalance, types: crewAllows(ctx, access, 'settings:manage') },
  };
});

export interface LedgerEntryDto {
  readonly id: string;
  readonly typeName: string;
  readonly entryDate: string;
  readonly minutes: number;
  readonly reason: LedgerReason;
  readonly reasonLabel: string;
  readonly note: string | null;
  readonly by: string | null;
  readonly at: string;
}

export interface PersonTimeOffDto {
  readonly personId: string;
  readonly name: string;
  readonly today: string;
  readonly types: readonly TimeOffTypeDto[];
  readonly balances: readonly {
    readonly typeId: string;
    readonly typeName: string;
    readonly minutes: number;
  }[];
  readonly requests: readonly TimeOffRequestDto[];
  readonly ledger: readonly LedgerEntryDto[];
  readonly can: { readonly decide: boolean; readonly balance: boolean; readonly ask: boolean };
}

async function personTimeOff(
  ctx: DomainContext,
  personId: string,
  can: PersonTimeOffDto['can'],
): Promise<PersonTimeOffDto> {
  const person = await personBasis(db, ctx.orgId, personId);
  if (!person) throw notFound('That person');
  const types = (await ensureTimeOffTypes(db, ctx.orgId)).map(toTypeDto);
  const balances = (await balancesFor(db, ctx.orgId, [personId])).get(personId) ?? new Map<string, number>();
  const rows = await requestsOf(db, ctx.orgId, personId, 40);
  const ledger = await ledgerOf(db, ctx.orgId, personId);
  const names = await userNames(db, [
    ...rows.flatMap((row) => [row.request.requestedBy, row.request.decidedBy, row.request.cancelledBy]),
    ...ledger.map((row) => row.entry.createdBy),
  ]);
  return {
    personId,
    name: person.name,
    today: todayInZone(person.timezone),
    types,
    balances: types
      .filter((type) => type.usesBalance)
      .map((type) => ({ typeId: type.id, typeName: type.name, minutes: balances.get(type.id) ?? 0 })),
    requests: rows.map((row) =>
      toRequestDto(
        {
          ...row,
          firstName: person.firstName,
          lastName: person.lastName,
          preferredName: person.preferredName,
          number: person.number,
          siteName: person.siteName,
        },
        names,
      ),
    ),
    ledger: ledger.map((row) => ({
      id: row.entry.id,
      typeName: row.typeName,
      entryDate: row.entry.entryDate,
      minutes: row.entry.minutes,
      reason: row.entry.reason as LedgerReason,
      reasonLabel: LEDGER_REASON_LABELS[row.entry.reason as LedgerReason] ?? row.entry.reason,
      note: row.entry.note,
      by: row.entry.createdBy ? nameOr(names, row.entry.createdBy) : null,
      at: row.entry.createdAt.toISOString(),
    })),
    can,
  };
}

/** The Time off tab of a person. */
export const readPersonTimeOff = scoped(async function readPersonTimeOff(
  ctx: DomainContext,
  personId: string,
): Promise<PersonTimeOffDto> {
  const access = crewForAction(await crewAccessFor(ctx), 'timeoff:decide');
  if (!isUuid(personId)) throw notFound('That person');
  const person = await personBasis(db, ctx.orgId, personId);
  if (!person) throw notFound('That person');
  const decide = crewAllows(ctx, access, 'timeoff:decide') && siteAllowed(access, person.homeSiteId);
  if (!decide && access.linkedPersonId !== personId)
    throw forbidden('Time off details are for supervisors, payroll and the person.');
  return personTimeOff(ctx, personId, {
    decide,
    balance: crewAllows(ctx, access, 'timeoff:balance'),
    ask: decide,
  });
});

/** My time off (My work): my requests, balances and the kinds I can ask for. */
export const readMyTimeOff = scoped(async function readMyTimeOff(
  ctx: DomainContext,
): Promise<PersonTimeOffDto> {
  const access = await requireSelf(ctx);
  return personTimeOff(ctx, access.linkedPersonId, { decide: false, balance: false, ask: true });
});

/** Waiting requests in the reader's sites (Home, the nav badge). */
export const countTimeOffWaiting = scoped(async function countTimeOffWaiting(ctx: DomainContext): Promise<{
  readonly count: number;
  readonly first: readonly {
    readonly id: string;
    readonly name: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly typeName: string;
  }[];
}> {
  const access = crewForAction(await crewAccessFor(ctx), 'timeoff:decide');
  if (!crewAllows(ctx, access, 'timeoff:decide')) return { count: 0, first: [] };
  const rows = await joined()
    .where(
      and(
        eq(timeOffRequests.orgId, ctx.orgId),
        eq(timeOffRequests.status, 'pending'),
        gte(timeOffRequests.endDate, addDays(todayInZone('UTC'), -60)),
      ),
    )
    .orderBy(asc(timeOffRequests.startDate), desc(timeOffRequests.createdAt));
  const mine = rows.filter(
    (row) => siteAllowed(access, row.homeSiteId) && row.request.personId !== access.linkedPersonId,
  );
  return {
    count: mine.length,
    first: mine.slice(0, 5).map((row) => ({
      id: row.request.id,
      name: personName(row),
      startDate: row.request.startDate,
      endDate: row.request.endDate,
      typeName: row.typeName,
    })),
  };
});

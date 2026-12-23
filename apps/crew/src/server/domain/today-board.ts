/**
 * The today board (docs/crew/SPEC.md 6.1 `/today`) and the Home tiles: per site, by area, who is
 * clocked in (since when, on break, on which area), who is scheduled and not here yet (late after
 * grace, with the minutes), and who is here with no shift. Built from the shifts people were sent
 * (`published_*`) and the live punches, so it matches the punches exactly. Readers: viewer and up;
 * a lead sees their crew only; a supervisor their sites. No pay or private field.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewAtSite } from '@kitstak/crew-bridge';
import { and, asc, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  people,
  publishedAssignments,
  publishedShifts,
  punches,
  sites,
  timeDays,
} from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { EXCEPTION_LABELS, isBlocking } from '@/lib/time/card';
import { formatClock, wallClock, weekStartOf } from '@/lib/time/zone';
import {
  canOverrideToday,
  todayFixFor,
  type TodayFix,
  type TodayInPunch,
  type TodayRowKind,
} from '@/lib/time/today-fix';
import { requireCrew } from './access';
import { calledOutOn } from './attendance';
import { approvedTimeOffBetween } from './time-off-days';
import { type CrewRole } from '@/lib/permissions';
import { todayInZone, type DomainContext } from './_shared';
import { clockStatuses } from './kiosk-public';
import { personName } from './schedule-dto';
import { rulesInForce } from './time-cards';

export interface TodayPerson {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly kind: string;
  readonly state: 'working' | 'on_break' | 'off';
  readonly since: string | null;
  readonly sinceText: string | null;
  readonly breakKind: 'meal' | 'rest' | null;
  readonly shiftText: string | null;
  readonly shiftStart: string | null;
  /** Minutes late past the grace time, or null. */
  readonly lateMinutes: number | null;
  /** Clocked out already today. */
  readonly doneText: string | null;
  /** The shift ended and they never came. */
  readonly missed: boolean;
  /** Out today: the time off type or "Called out" for supervisors and up, "Out" for a lead or a viewer. */
  readonly outText: string | null;
  /** The manager override this reader may open from the row (add or correct a clock in), or null. */
  readonly fix: TodayFix | null;
}

export interface TodayArea {
  readonly areaId: string | null;
  readonly name: string;
  readonly color: string | null;
  readonly here: readonly TodayPerson[];
  readonly notHere: readonly TodayPerson[];
  readonly done: readonly TodayPerson[];
}

export interface TodaySite {
  readonly siteId: string;
  readonly siteName: string;
  readonly timezone: string;
  readonly today: string;
  readonly nowText: string;
  readonly lateGraceMinutes: number;
  readonly counts: {
    readonly here: number;
    readonly onBreak: number;
    readonly notHereYet: number;
    readonly late: number;
    readonly noShift: number;
    readonly scheduled: number;
    readonly done: number;
    readonly out: number;
  };
  readonly areas: readonly TodayArea[];
  readonly noShift: readonly TodayPerson[];
  /** Scheduled today and out (time off or called out). */
  readonly out: readonly TodayPerson[];
  /** The reader may mark someone as called out here. */
  readonly canCallOut: boolean;
  /** The reader may override times here (add or correct a clock in). */
  readonly canEditTime: boolean;
  /** The site's areas, for the area picker of a clock in. */
  readonly areaOptions: readonly { readonly id: string; readonly name: string }[];
}

interface SiteRow {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  readonly weekStart: number;
}

/** The live clock in that started each open run, so a manager can correct it from the board. */
async function liveClockIns(
  orgId: string,
  personIds: readonly string[],
  statuses: ReadonlyMap<string, { readonly workDate: string | null }>,
  timezone: string,
): Promise<Map<string, TodayInPunch>> {
  const found = new Map<string, TodayInPunch>();
  if (personIds.length === 0) return found;
  const rows = await db
    .select({
      id: punches.id,
      personId: punches.personId,
      punchedAt: punches.punchedAt,
      workDate: punches.workDate,
      areaId: punches.areaId,
    })
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        inArray(punches.personId, [...personIds]),
        eq(punches.kind, 'in'),
        isNull(punches.supersededAt),
        gte(punches.punchedAt, new Date(Date.now() - 4 * 86_400_000)),
      ),
    )
    .orderBy(desc(punches.punchedAt));
  for (const row of rows) {
    if (found.has(row.personId) || statuses.get(row.personId)?.workDate !== row.workDate) continue;
    const wall = wallClock(row.punchedAt, timezone);
    found.set(row.personId, {
      id: row.id,
      workDate: row.workDate,
      clock24: `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`,
      time: formatClock(row.punchedAt, timezone),
      areaId: row.areaId,
      nextDay: wall.date > row.workDate,
    });
  }
  return found;
}

async function boardFor(
  site: SiteRow,
  visible: (personId: string, shiftLead: string | null) => boolean,
  ctx: DomainContext,
  now: Date,
  sight: {
    readonly reasons: boolean;
    readonly callOut: boolean;
    readonly role: CrewRole;
    readonly readerPersonId: string | null;
  },
): Promise<TodaySite> {
  const today = todayInZone(site.timezone, now);
  const { rules } = await rulesInForce(db, ctx.orgId, site.id, weekStartOf(today, site.weekStart));
  const shiftRows = await db
    .select({
      personId: publishedAssignments.personId,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      areaId: publishedShifts.areaId,
      leadPersonId: publishedShifts.leadPersonId,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedShifts.siteId, site.id),
        eq(publishedShifts.workDate, today),
        eq(publishedShifts.status, 'active'),
      ),
    )
    .orderBy(asc(publishedShifts.startAt));
  // Anyone who punched at this site in the last day and a half (night shifts cross midnight).
  const punchedHere = await db
    .selectDistinct({ personId: punches.personId })
    .from(punches)
    .where(
      and(
        eq(punches.orgId, ctx.orgId),
        eq(punches.siteId, site.id),
        isNull(punches.supersededAt),
        gte(punches.punchedAt, new Date(now.getTime() - 36 * 3_600_000)),
      ),
    );
  const ids = [
    ...new Set([...shiftRows.map((row) => row.personId), ...punchedHere.map((row) => row.personId)]),
  ];
  const personRows =
    ids.length > 0
      ? await db
          .select({
            id: people.id,
            number: people.number,
            firstName: people.firstName,
            lastName: people.lastName,
            preferredName: people.preferredName,
            kind: people.kind,
            usualAreaId: people.usualAreaId,
            leadPersonId: people.leadPersonId,
          })
          .from(people)
          .where(and(eq(people.orgId, ctx.orgId), inArray(people.id, ids)))
      : [];
  const statuses = await clockStatuses(db, ctx.orgId, ids, now);
  const todaysDays =
    ids.length > 0
      ? await db
          .select({ personId: timeDays.personId, lastOut: timeDays.lastOut, firstIn: timeDays.firstIn })
          .from(timeDays)
          .where(
            and(eq(timeDays.orgId, ctx.orgId), inArray(timeDays.personId, ids), eq(timeDays.workDate, today)),
          )
      : [];
  const offRows = ids.length > 0 ? await approvedTimeOffBetween(db, ctx.orgId, today, today, ids) : [];
  const calledOut = await calledOutOn(ctx.orgId, site.id, today);
  const outOf = (personId: string): string | null => {
    const off = offRows.find((row) => row.personId === personId);
    if (off) return sight.reasons ? off.typeName : 'Out';
    if (calledOut.has(personId)) return sight.reasons ? 'Called out' : 'Out';
    return null;
  };
  const out: TodayPerson[] = [];
  const canEditTime = canOverrideToday(sight.role);
  const hereIds = ids.filter((id) => (statuses.get(id)?.state ?? 'off') !== 'off');
  const inPunches = canEditTime
    ? await liveClockIns(ctx.orgId, hereIds, statuses, site.timezone)
    : new Map<string, TodayInPunch>();
  const wall = wallClock(now, site.timezone);
  const nowClock24 = `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`;
  const withFix = (entry: TodayPerson, kind: TodayRowKind): TodayPerson => ({
    ...entry,
    fix: todayFixFor({
      role: sight.role,
      readerPersonId: sight.readerPersonId,
      personId: entry.personId,
      kind,
      today,
      nowClock24,
      inPunch: inPunches.get(entry.personId) ?? null,
    }),
  });
  const areaRows = await db
    .select({ id: areas.id, name: areas.name, color: areas.color })
    .from(areas)
    .where(and(eq(areas.orgId, ctx.orgId), eq(areas.siteId, site.id), isNull(areas.deletedAt)))
    .orderBy(asc(areas.position), asc(areas.name));

  const groups = new Map<string, { here: TodayPerson[]; notHere: TodayPerson[]; done: TodayPerson[] }>();
  const group = (areaId: string | null) => {
    const key = areaId ?? 'none';
    if (!groups.has(key)) groups.set(key, { here: [], notHere: [], done: [] });
    return groups.get(key)!;
  };
  const noShift: TodayPerson[] = [];
  let late = 0;
  let scheduled = 0;
  for (const person of personRows) {
    const shift = shiftRows.find((row) => row.personId === person.id) ?? null;
    if (!visible(person.id, shift?.leadPersonId ?? null)) continue;
    const status = statuses.get(person.id);
    const day = todaysDays.find((row) => row.personId === person.id);
    const state = status?.state ?? 'off';
    const startedLate =
      shift && state === 'off' && !day?.firstIn
        ? Math.floor((now.getTime() - shift.startAt.getTime()) / 60_000)
        : null;
    const lateMinutes = startedLate !== null && startedLate > rules.lateGraceMinutes ? startedLate : null;
    const entry: TodayPerson = {
      personId: person.id,
      name: personName(person),
      number: person.number,
      kind: person.kind,
      state,
      since: status?.since?.toISOString() ?? null,
      sinceText: status?.since ? formatClock(status.since, site.timezone) : null,
      breakKind: status?.breakKind ?? null,
      shiftText: shift
        ? `${formatClock(shift.startAt, site.timezone)} to ${formatClock(shift.endAt, site.timezone)}`
        : null,
      shiftStart: shift?.startAt.toISOString() ?? null,
      lateMinutes,
      doneText: state === 'off' && day?.lastOut ? formatClock(day.lastOut, site.timezone) : null,
      missed: Boolean(shift && state === 'off' && !day?.firstIn && shift.endAt.getTime() <= now.getTime()),
      outText: shift ? outOf(person.id) : null,
      fix: null,
    };
    if (shift) scheduled += 1;
    if (state !== 'off') {
      const here = withFix(entry, 'here');
      group(status?.areaId ?? shift?.areaId ?? person.usualAreaId).here.push(here);
      if (!shift) noShift.push(here);
    } else if (day?.lastOut) group(shift?.areaId ?? person.usualAreaId).done.push(entry);
    else if (shift && entry.outText) out.push({ ...entry, lateMinutes: null, missed: false });
    else if (shift) {
      if (lateMinutes !== null) late += 1;
      group(shift.areaId ?? person.usualAreaId).notHere.push(withFix(entry, 'notHere'));
    }
  }
  const byName = (a: TodayPerson, b: TodayPerson) => a.name.localeCompare(b.name);
  const areasOut: TodayArea[] = [
    ...areaRows.map((area) => ({ areaId: area.id as string | null, name: area.name, color: area.color })),
    { areaId: null, name: 'No area', color: null },
  ]
    .map((area) => {
      const found = groups.get(area.areaId ?? 'none') ?? { here: [], notHere: [], done: [] };
      return {
        ...area,
        here: found.here.sort(byName),
        notHere: found.notHere.sort((a, b) => (b.lateMinutes ?? -1) - (a.lateMinutes ?? -1) || byName(a, b)),
        done: found.done.sort(byName),
      };
    })
    .filter((area) => area.here.length + area.notHere.length + area.done.length > 0 || area.areaId !== null);
  const allHere = areasOut.flatMap((area) => area.here);
  return {
    siteId: site.id,
    siteName: site.name,
    timezone: site.timezone,
    today,
    nowText: formatClock(now, site.timezone),
    lateGraceMinutes: rules.lateGraceMinutes,
    counts: {
      here: allHere.filter((person) => person.state === 'working').length,
      onBreak: allHere.filter((person) => person.state === 'on_break').length,
      notHereYet: areasOut.reduce((sum, area) => sum + area.notHere.length, 0),
      late,
      noShift: noShift.length,
      scheduled,
      done: areasOut.reduce((sum, area) => sum + area.done.length, 0),
      out: out.length,
    },
    areas: areasOut,
    noShift: noShift.sort(byName),
    out: out.sort(byName),
    canCallOut: sight.callOut,
    canEditTime,
    areaOptions: canEditTime ? areaRows.map((area) => ({ id: area.id, name: area.name })) : [],
  };
}

export const readTodayBoard = scoped(async function readTodayBoard(
  ctx: DomainContext,
  options: { readonly siteId?: string | null } = {},
): Promise<TodaySite[]> {
  const access = await requireCrew(ctx, 'crew:read');
  const siteRows = await db
    .select({
      id: sites.id,
      name: sites.name,
      timezone: sites.timezone,
      weekStart: sites.weekStart,
      isDefault: sites.isDefault,
    })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  const inScope = siteRows
    .filter((site) => !access.siteIds || access.siteIds.includes(site.id))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const wanted = options.siteId ? inScope.filter((site) => site.id === options.siteId) : inScope;
  let crew: Set<string> | null = null;
  if (access.role === 'lead') {
    const mine = access.linkedPersonId
      ? await db
          .select({ id: people.id })
          .from(people)
          .where(
            and(
              eq(people.orgId, ctx.orgId),
              or(eq(people.leadPersonId, access.linkedPersonId), eq(people.id, access.linkedPersonId)),
            ),
          )
      : [];
    crew = new Set(mine.map((row) => row.id));
  }
  const visible = (personId: string, shiftLead: string | null) =>
    crew === null ||
    crew.has(personId) ||
    (access.linkedPersonId !== null && shiftLead === access.linkedPersonId);
  const now = new Date();
  return Promise.all(
    wanted.map((site) => {
      const local = crewAtSite(access, site.id);
      const sight = {
        reasons: crewAllows(ctx, local, 'attendance:read'),
        callOut: crewAllows(ctx, local, 'attendance:edit'),
        role: local.role,
        readerPersonId: local.linkedPersonId,
      };
      return boardFor(site, local.role === 'lead' ? visible : () => true, ctx, now, sight);
    }),
  );
});

export interface NeedsFixRow {
  readonly personId: string;
  readonly name: string;
  readonly workDate: string;
  readonly siteName: string;
  readonly labels: readonly string[];
  readonly blocking: boolean;
}

/** Time cards with something to fix in the last 14 days, worst first (blocking, then oldest). */
export const readNeedsFix = scoped(async function readNeedsFix(
  ctx: DomainContext,
  options: { readonly limit?: number } = {},
): Promise<{ readonly total: number; readonly blocking: number; readonly rows: readonly NeedsFixRow[] }> {
  const access = await requireCrew(ctx, 'crew:read');
  if (access.role === 'viewer' || access.role === 'none') return { total: 0, blocking: 0, rows: [] };
  const since = addDays(new Date().toISOString().slice(0, 10), -14);
  const rows = await db
    .select({
      personId: timeDays.personId,
      workDate: timeDays.workDate,
      exceptions: timeDays.exceptions,
      siteId: timeDays.siteId,
      siteName: sites.name,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      homeSiteId: people.homeSiteId,
      leadPersonId: people.leadPersonId,
    })
    .from(timeDays)
    .innerJoin(people, and(eq(people.orgId, timeDays.orgId), eq(people.id, timeDays.personId)))
    .innerJoin(sites, and(eq(sites.orgId, timeDays.orgId), eq(sites.id, timeDays.siteId)))
    .where(
      and(
        eq(timeDays.orgId, ctx.orgId),
        gte(timeDays.workDate, since),
        lt(timeDays.workDate, addDays(since, 30)),
      ),
    )
    .orderBy(asc(timeDays.workDate));
  const mine = rows.filter((row) => {
    if (row.exceptions.length === 0) return false;
    if (access.siteIds && !access.siteIds.includes(row.homeSiteId)) return false;
    const local = crewAtSite(access, row.homeSiteId);
    if (local.role === 'viewer' || local.role === 'none') return false;
    if (local.role === 'lead')
      return Boolean(access.linkedPersonId) && row.leadPersonId === access.linkedPersonId;
    return true;
  });
  // A shift still going is not a missing clock out: drop those two until the person clocks out.
  const openIds = [
    ...new Set(
      mine
        .filter(
          (row) => row.exceptions.includes('missing_out') || row.exceptions.includes('missing_break_end'),
        )
        .map((row) => row.personId),
    ),
  ];
  const open = await clockStatuses(db, ctx.orgId, openIds, new Date());
  const live = mine
    .map((row) => {
      const status = open.get(row.personId);
      const stillGoing = status && status.state !== 'off' && status.workDate === row.workDate;
      return stillGoing
        ? {
            ...row,
            exceptions: row.exceptions.filter(
              (code) => code !== 'missing_out' && code !== 'missing_break_end',
            ),
          }
        : row;
    })
    .filter((row) => row.exceptions.length > 0);
  const out = live
    .map((row) => ({
      personId: row.personId,
      name: personName(row),
      workDate: row.workDate,
      siteName: row.siteName,
      labels: row.exceptions.map((code) => EXCEPTION_LABELS[code as keyof typeof EXCEPTION_LABELS] ?? code),
      blocking: row.exceptions.some(isBlocking),
    }))
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || a.workDate.localeCompare(b.workDate));
  return {
    total: out.length,
    blocking: out.filter((row) => row.blocking).length,
    rows: out.slice(0, options.limit ?? 8),
  };
});

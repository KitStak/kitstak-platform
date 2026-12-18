/**
 * The attendance engine in the database (docs/crew/SPEC.md 4.7). `recomputeAttendanceDay` works one
 * site and work date: for every shift people were sent (`published_*`), it reads their punches,
 * approved time off and called out rows, asks the pure rules (src/lib/time/attendance.ts) what is
 * true, and makes the stored events match:
 *   - a new fact is inserted (`source = 'auto'`);
 *   - a fact whose minutes changed is updated (an excuse stays);
 *   - an automatic event that stopped being true (a fix added the clock in, time off was approved)
 *     gets `deleted_at`, unless a supervisor voided it, which keeps it on record;
 *   - a voided event is never made again.
 * Called out rows (`source = 'manual'`) are never touched here.
 *
 * When: the day rollover (`rolloverSite`, the first cron tick after 03:00 site time, for the days
 * after `sites.last_rollover_date` up to yesterday), and right away on a punch, fix, time off or
 * schedule change for a day the rollover already worked (`recomputePersonDays`; a publish or Send
 * changes works again each person and day whose sent shifts changed, in `published.ts`). Days the rollover
 * has not reached yet are left to it, so the seed's lates are found by the rollover, not by the seed.
 * Not an entry point: callers check the role first.
 */
import 'server-only';
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  attendanceEvents,
  people,
  publishedAssignments,
  publishedShifts,
  punches,
  sites,
  timeDays,
  timeOffRequests,
} from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { detectAttendance, type AutoAttendanceKind } from '@/lib/time/attendance';
import { todayInZone } from './_shared';
import { rulesInForce } from './time-cards';
import type { PlanWrites } from './plan-sources';
import { fillPlanActuals, takePlanSnapshot } from './plan-core';

/** How far back the first rollover of a site reaches. */
export const FIRST_ROLLOVER_DAYS = 7;
/** The rollover starts after this hour, site time. */
export const ROLLOVER_HOUR = 3;

export interface DayResult {
  readonly shifts: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
}

const EMPTY: DayResult = { shifts: 0, added: 0, changed: 0, removed: 0 };

export async function recomputeAttendanceDay(
  tx: Executor,
  orgId: string,
  siteId: string,
  workDate: string,
  options: { readonly now?: Date; readonly personIds?: readonly string[] } = {},
): Promise<DayResult> {
  const now = options.now ?? new Date();
  const only = options.personIds && options.personIds.length > 0 ? [...options.personIds] : null;
  const { rules } = await rulesInForce(tx, orgId, siteId, workDate);
  const shiftRows = await tx
    .select({
      shiftId: publishedShifts.shiftId,
      personId: publishedAssignments.personId,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .innerJoin(
      people,
      and(eq(people.orgId, publishedAssignments.orgId), eq(people.id, publishedAssignments.personId)),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, orgId),
        eq(publishedShifts.siteId, siteId),
        eq(publishedShifts.workDate, workDate),
        eq(publishedShifts.status, 'active'),
        isNull(people.deletedAt),
        only ? inArray(publishedAssignments.personId, only) : undefined,
      ),
    );
  const existing = await tx
    .select()
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, orgId),
        eq(attendanceEvents.siteId, siteId),
        eq(attendanceEvents.workDate, workDate),
        isNull(attendanceEvents.deletedAt),
        only ? inArray(attendanceEvents.personId, only) : undefined,
      ),
    );
  const personIds = [
    ...new Set([...shiftRows.map((row) => row.personId), ...existing.map((row) => row.personId)]),
  ];
  if (personIds.length === 0) return EMPTY;
  const punchRows = await tx
    .select({ personId: punches.personId, kind: punches.kind, at: punches.punchedAt })
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        inArray(punches.personId, personIds),
        isNull(punches.supersededAt),
        gte(punches.workDate, addDays(workDate, -1)),
        lte(punches.workDate, addDays(workDate, 1)),
      ),
    );
  const offRows = await tx
    .select({ personId: timeOffRequests.personId })
    .from(timeOffRequests)
    .where(
      and(
        eq(timeOffRequests.orgId, orgId),
        inArray(timeOffRequests.personId, personIds),
        eq(timeOffRequests.status, 'approved'),
        lte(timeOffRequests.startDate, workDate),
        gte(timeOffRequests.endDate, workDate),
      ),
    );
  const off = new Set(offRows.map((row) => row.personId));
  const live = existing.filter((row) => row.voidedAt === null);
  const calledOut = (personId: string, shiftId: string) =>
    live.some(
      (row) =>
        row.kind === 'called_out' &&
        row.personId === personId &&
        (row.shiftId === shiftId || row.shiftId === null),
    );

  const wanted = new Map<
    string,
    {
      personId: string;
      shiftId: string;
      startAt: Date;
      endAt: Date;
      kind: AutoAttendanceKind;
      minutes: number | null;
    }
  >();
  for (const shift of shiftRows) {
    const found = detectAttendance({
      shift: { startAt: shift.startAt, endAt: shift.endAt },
      punches: punchRows
        .filter((row) => row.personId === shift.personId)
        .map((row) => ({ kind: row.kind as 'in', at: row.at })),
      lateGraceMinutes: rules.lateGraceMinutes,
      earlyOutGraceMinutes: rules.earlyOutGraceMinutes,
      timeOff: off.has(shift.personId),
      calledOut: calledOut(shift.personId, shift.shiftId),
      now,
    });
    for (const event of found)
      wanted.set(`${shift.personId}|${shift.shiftId}|${event.kind}`, { ...shift, ...event });
  }

  let added = 0;
  let changed = 0;
  let removed = 0;
  const stamp = new Date();
  for (const row of existing.filter((entry) => entry.source === 'auto')) {
    const key = `${row.personId}|${row.shiftId}|${row.kind}`;
    const want = wanted.get(key);
    if (want) {
      wanted.delete(key);
      if (row.voidedAt === null && row.minutes !== want.minutes) {
        await tx
          .update(attendanceEvents)
          .set({ minutes: want.minutes, shiftStart: want.startAt, shiftEnd: want.endAt, updatedAt: stamp })
          .where(and(eq(attendanceEvents.orgId, orgId), eq(attendanceEvents.id, row.id)));
        changed += 1;
      }
      continue;
    }
    if (row.voidedAt !== null) continue;
    await tx
      .update(attendanceEvents)
      .set({ deletedAt: stamp, updatedAt: stamp })
      .where(and(eq(attendanceEvents.orgId, orgId), eq(attendanceEvents.id, row.id)));
    removed += 1;
  }
  const fresh = [...wanted.values()];
  if (fresh.length > 0) {
    await tx
      .insert(attendanceEvents)
      .values(
        fresh.map((event) => ({
          orgId,
          personId: event.personId,
          siteId,
          workDate,
          shiftId: event.shiftId,
          shiftStart: event.startAt,
          shiftEnd: event.endAt,
          kind: event.kind,
          minutes: event.minutes,
          source: 'auto',
        })),
      )
      .onConflictDoNothing();
    added = fresh.length;
  }
  return { shifts: shiftRows.length, added, changed, removed };
}

/** A site's day rollover: every day after `last_rollover_date` up to yesterday (site time), then the mark moves. */
export async function rolloverSite(
  tx: Executor,
  orgId: string,
  siteId: string,
  options: { readonly now?: Date; readonly from?: string; readonly writes?: PlanWrites } = {},
): Promise<{ readonly days: number; readonly through: string | null } & DayResult> {
  const now = options.now ?? new Date();
  const [site] = await tx
    .select({ timezone: sites.timezone, last: sites.lastRolloverDate })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  if (!site) return { days: 0, through: null, ...EMPTY };
  const yesterday = addDays(todayInZone(site.timezone, now), -1);
  const from =
    options.from ?? (site.last ? addDays(site.last, 1) : addDays(yesterday, -(FIRST_ROLLOVER_DAYS - 1)));
  const total = { days: 0, shifts: 0, added: 0, changed: 0, removed: 0 };
  for (let date = from; date <= yesterday; date = addDays(date, 1)) {
    const result = await recomputeAttendanceDay(tx, orgId, siteId, date, { now });
    total.days += 1;
    total.shifts += result.shifts;
    total.added += result.added;
    total.changed += result.changed;
    total.removed += result.removed;
  }
  if (!site.last || site.last < yesterday)
    await tx
      .update(sites)
      .set({ lastRolloverDate: yesterday })
      .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  await planAtDayStart(tx, orgId, siteId, from, yesterday, options.writes);
  return { ...total, through: yesterday };
}

/**
 * The labor plan at the site's day start (SPEC 5.7): the snapshot of today's plan, taken once, and the worked
 * hours of the days just rolled over, from their time cards, so the plan page can show plan against actual.
 */
async function planAtDayStart(
  tx: Executor,
  orgId: string,
  siteId: string,
  from: string,
  through: string,
  writes?: PlanWrites,
): Promise<void> {
  const [site] = await tx
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  if (!site) return;
  await takePlanSnapshot(
    tx,
    orgId,
    {
      id: site.id,
      code: site.code,
      name: site.name,
      timezone: site.timezone,
      weekStart: site.weekStart,
      defaultTemplateId: site.defaultTemplateId,
    },
    addDays(through, 1),
    writes,
  );
  if (from > through) return;
  const worked = await tx
    .select({ workDate: timeDays.workDate, minutes: timeDays.workedMinutes })
    .from(timeDays)
    .where(
      and(
        eq(timeDays.orgId, orgId),
        eq(timeDays.siteId, siteId),
        gte(timeDays.workDate, from),
        lte(timeDays.workDate, through),
      ),
    );
  const byDate = new Map<string, number>();
  for (const row of worked) byDate.set(row.workDate, (byDate.get(row.workDate) ?? 0) + row.minutes);
  const dates: string[] = [];
  for (let date = from; date <= through; date = addDays(date, 1)) dates.push(date);
  await fillPlanActuals(tx, orgId, siteId, dates, byDate);
}

/** True when the site clock is past the rollover hour and yesterday was not worked yet. */
export function rolloverDue(timezone: string, last: string | null, now: Date): boolean {
  const hour = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now),
  );
  if (hour < ROLLOVER_HOUR) return false;
  const yesterday = addDays(todayInZone(timezone, now), -1);
  return !last || last < yesterday;
}

/**
 * After a punch, fix, time off or schedule change: works again the days the rollover already worked,
 * for one person, at every site they had a shift or an event that day. Later days wait for the rollover.
 */
export async function recomputePersonDays(
  tx: Executor,
  orgId: string,
  personId: string,
  dates: readonly string[],
): Promise<number> {
  if (dates.length === 0) return 0;
  const unique = [...new Set(dates)];
  const shiftSites = await tx
    .selectDistinct({ siteId: publishedShifts.siteId, workDate: publishedShifts.workDate })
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
        eq(publishedAssignments.orgId, orgId),
        eq(publishedAssignments.personId, personId),
        inArray(publishedShifts.workDate, unique),
      ),
    );
  const eventSites = await tx
    .selectDistinct({ siteId: attendanceEvents.siteId, workDate: attendanceEvents.workDate })
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, orgId),
        eq(attendanceEvents.personId, personId),
        inArray(attendanceEvents.workDate, unique),
        isNull(attendanceEvents.deletedAt),
      ),
    );
  const pairs = new Map<string, { siteId: string; workDate: string }>();
  for (const row of [...shiftSites, ...eventSites]) pairs.set(`${row.siteId}|${row.workDate}`, row);
  if (pairs.size === 0) return 0;
  const siteRows = await tx
    .select({ id: sites.id, last: sites.lastRolloverDate })
    .from(sites)
    .where(
      and(
        eq(sites.orgId, orgId),
        inArray(sites.id, [...new Set([...pairs.values()].map((pair) => pair.siteId))]),
      ),
    );
  const lastOf = new Map(siteRows.map((row) => [row.id, row.last]));
  let worked = 0;
  for (const pair of pairs.values()) {
    const last = lastOf.get(pair.siteId);
    if (!last || pair.workDate > last) continue;
    await recomputeAttendanceDay(tx, orgId, pair.siteId, pair.workDate, { personIds: [personId] });
    worked += 1;
  }
  return worked;
}

/** Every date in a range (for time off changes). */
export function rangeDates(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  for (let date = startDate; date <= endDate && out.length < 120; date = addDays(date, 1)) out.push(date);
  return out;
}

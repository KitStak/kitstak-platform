/**
 * "Fill open spots" (polish round 3): one click puts people on the open spots of a site week, the
 * way UKG, Deputy and When I Work auto fill. Only days from today on, only the site's own active
 * people, and only someone with no warning at all on that shift: not on time off, inside the hours
 * they gave, cleared for what the shift needs, no overlap, not over the weekly hours, started and not
 * ended. Among those it prefers people whose usual area is the shift's area, then the fewest hours
 * already this week. Spots nobody fits stay open, and the answer says how many. It never grows a
 * shift, and everything it adds can be taken off again like any other assignment.
 */
import 'server-only';
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { scoped } from '@/server/db/scope';
import { people, shiftAssignments, shifts } from '@/server/db/schema';
import { invalid, isDomainError } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { assignmentWarnings, paidMinutes, type PersonShift } from '@/lib/schedule';
import { weekStartOf } from '@/lib/time/zone';
import { requireCrew } from './access';
import { inTx, todayInZone, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { availabilityWarning, loadAvailability } from './availability';
import { clearanceFor, clearanceKey } from './skills-core';
import { approvedTimeOffBetween } from './time-off-days';
import {
  insertAssignment,
  loadSite,
  markChanged,
  personShifts,
  requireSiteScope,
  weeklyLimit,
} from './schedule-core';

export interface FillInput {
  readonly siteId: string;
  readonly weekStart: string;
  /** Only this day (the plan's "Fill the gap"). Leave out for every day from today on. */
  readonly date?: string | null;
}

export interface FillResult {
  readonly filled: number;
  /** Open spots nobody fit. */
  readonly stillOpen: number;
  readonly shifts: number;
}

interface Candidate {
  readonly id: string;
  readonly areaId: string | null;
  readonly lastName: string;
  readonly facts: {
    readonly id: string;
    readonly status: string;
    readonly startDate: string | null;
    readonly endDate: string | null;
  };
}

export const fillOpenSpots = scoped(async function fillOpenSpots(
  ctx: DomainContext,
  input: FillInput,
): Promise<FillResult> {
  const access = await requireCrew(ctx, 'schedule:draft');
  requireSiteScope(access, input.siteId);
  if (!isRealDate(input.weekStart) || (input.date && !isRealDate(input.date)))
    throw invalid('Pick a real week.');
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const from = [todayInZone(site.timezone), weekStart, input.date ?? weekStart].sort().at(-1)!;
    const to = input.date ?? addDays(weekStart, 6);
    const open = (
      await tx
        .select({
          shift: shifts,
          taken: sql<number>`(select count(*)::int from crew.shift_assignments a where a.org_id = ${shifts.orgId} and a.shift_id = ${shifts.id} and a.deleted_at is null)`,
        })
        .from(shifts)
        .where(
          and(
            eq(shifts.orgId, ctx.orgId),
            eq(shifts.siteId, site.id),
            eq(shifts.weekStart, weekStart),
            eq(shifts.status, 'active'),
            isNull(shifts.deletedAt),
            gte(shifts.workDate, from),
            sql`${shifts.workDate} <= ${to}`,
          ),
        )
        .orderBy(asc(shifts.workDate), asc(shifts.startAt))
    ).filter((row) => row.shift.headcount > row.taken);
    if (open.length === 0) return { filled: 0, stillOpen: 0, shifts: 0 };

    const pool: Candidate[] = (
      await tx
        .select({
          id: people.id,
          areaId: people.usualAreaId,
          lastName: people.lastName,
          status: people.status,
          startDate: people.startDate,
          endDate: people.endDate,
        })
        .from(people)
        .where(
          and(
            eq(people.orgId, ctx.orgId),
            eq(people.homeSiteId, site.id),
            eq(people.status, 'active'),
            isNull(people.deletedAt),
          ),
        )
        .orderBy(asc(people.lastName), asc(people.firstName))
    ).map((row) => ({
      id: row.id,
      areaId: row.areaId,
      lastName: row.lastName,
      facts: { id: row.id, status: row.status, startDate: row.startDate, endDate: row.endDate },
    }));
    const ids = pool.map((person) => person.id);
    const limit = await weeklyLimit(tx, ctx.orgId, site.id, weekStart);
    const around = await personShifts(tx, ctx.orgId, ids, addDays(weekStart, -1), addDays(weekStart, 8));
    const timeOff = await approvedTimeOffBetween(tx, ctx.orgId, weekStart, addDays(weekStart, 6), ids);
    const patterns = await loadAvailability(tx, ctx.orgId, ids);
    const cleared = await clearanceFor(
      tx,
      ctx.orgId,
      open.flatMap(({ shift }) => ids.map((personId) => ({ personId, shiftId: shift.id }))),
    );
    const onShift = new Set(
      (
        await tx
          .select({ shiftId: shiftAssignments.shiftId, personId: shiftAssignments.personId })
          .from(shiftAssignments)
          .where(
            and(
              eq(shiftAssignments.orgId, ctx.orgId),
              inArray(
                shiftAssignments.shiftId,
                open.map(({ shift }) => shift.id),
              ),
              isNull(shiftAssignments.deletedAt),
            ),
          )
      ).map((row) => `${row.shiftId}|${row.personId}`),
    );

    const toShift = (row: {
      shiftId: string;
      workDate: string;
      startAt: Date;
      endAt: Date;
      unpaidBreakMinutes: number;
    }): PersonShift => ({
      ...row,
      inWeek: row.workDate >= weekStart && row.workDate <= addDays(weekStart, 6),
    });
    const held = new Map<string, PersonShift[]>();
    for (const row of around) held.set(row.personId, [...(held.get(row.personId) ?? []), toShift(row)]);
    const weekMinutes = (personId: string) =>
      (held.get(personId) ?? [])
        .filter((entry) => entry.inWeek)
        .reduce((sum, entry) => sum + paidMinutes(entry.startAt, entry.endAt, entry.unpaidBreakMinutes), 0);

    let filled = 0;
    let stillOpen = 0;
    for (const { shift, taken } of open) {
      const target = toShift({
        shiftId: shift.id,
        workDate: shift.workDate,
        startAt: shift.startAt,
        endAt: shift.endAt,
        unpaidBreakMinutes: shift.unpaidBreakMinutes,
      });
      const fits = pool.filter((person) => {
        if (onShift.has(`${shift.id}|${person.id}`)) return false;
        if (
          timeOff.some(
            (row) =>
              row.personId === person.id && row.startDate <= shift.workDate && row.endDate >= shift.workDate,
          )
        )
          return false;
        const warnings = assignmentWarnings({
          target,
          others: held.get(person.id) ?? [],
          person: person.facts,
          weeklyLimitMinutes: limit,
          clearance: cleared.get(clearanceKey(person.id, shift.id)) ?? [],
          availability: availabilityWarning(patterns.get(person.id), shift, site.timezone),
        });
        return warnings.length === 0;
      });
      const ranked = [...fits].sort(
        (a, b) =>
          Number(b.areaId !== null && b.areaId === shift.areaId) -
            Number(a.areaId !== null && a.areaId === shift.areaId) ||
          weekMinutes(a.id) - weekMinutes(b.id) ||
          a.lastName.localeCompare(b.lastName),
      );
      let spots = shift.headcount - taken;
      for (const person of ranked) {
        if (spots === 0) break;
        try {
          await insertAssignment(tx, ctx, shift, person.id, { weeklyLimit: limit });
        } catch (error) {
          if (isDomainError(error)) continue;
          throw error;
        }
        onShift.add(`${shift.id}|${person.id}`);
        held.set(person.id, [...(held.get(person.id) ?? []), target]);
        filled += 1;
        spots -= 1;
      }
      stillOpen += spots;
    }
    if (filled > 0) {
      await markChanged(tx, ctx.orgId, site.id, weekStart);
      await logActivity(tx, ctx, {
        verb: 'schedule.auto_filled',
        entityType: 'schedule_week',
        after: { siteId: site.id, weekStart, date: input.date ?? null, filled, stillOpen },
      });
    }
    return { filled, stillOpen, shifts: open.length };
  });
});

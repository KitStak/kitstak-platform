/**
 * When each person can work (migration 0011, polish round 3). A worker sets their own on `/me`; a
 * supervisor, admin or owner sets it on the person page for the people they manage. The schedule
 * reads it to warn (and ask for a reason) when someone goes on a shift outside it, the pickers put
 * free people first, and the one click fill skips anyone it does not fit.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewForAction } from '@kitstak/crew-bridge';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, personAvailability, sites } from '@/server/db/schema';
import { invalid, notFound } from '@/server/errors';
import { availabilityProblem, type Availability, type AvailabilityDay } from '@/lib/availability';
import { isRealDate } from '@/lib/dates';
import type { ScheduleWarning } from '@/lib/schedule';
import { zonedToUtc } from '@/lib/time/zone';
import { accessDenied, crewAccessFor, type CrewAccess } from './access';
import { inTx, isUuid, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { siteInScope } from './people';

const EMPTY: Availability = { days: [], until: null };

/** Every person's pattern, in one query. People with no rows are left out (free). */
export async function loadAvailability(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<Map<string, Availability>> {
  const out = new Map<string, Availability>();
  if (personIds.length === 0) return out;
  const found = await executor
    .select()
    .from(personAvailability)
    .where(
      and(eq(personAvailability.orgId, orgId), inArray(personAvailability.personId, [...new Set(personIds)])),
    );
  for (const row of found) {
    const current = out.get(row.personId) ?? { days: [], until: row.untilDate };
    out.set(row.personId, {
      days: [
        ...current.days,
        {
          weekday: row.weekday,
          available: row.available,
          fromMinute: row.fromMinute,
          toMinute: row.toMinute,
        },
      ],
      until: current.until ?? row.untilDate,
    });
  }
  return out;
}

/** A shift's local start and end minutes on its work date (the end can pass midnight, so past 1440). */
export function shiftMinutes(
  workDate: string,
  startAt: Date,
  endAt: Date,
  timezone: string,
): { readonly start: number; readonly end: number } {
  const midnight = zonedToUtc(workDate, '00:00', timezone).getTime();
  return {
    start: Math.round((startAt.getTime() - midnight) / 60_000),
    end: Math.round((endAt.getTime() - midnight) / 60_000),
  };
}

export async function siteZone(executor: Executor, orgId: string, siteId: string): Promise<string> {
  const [site] = await executor
    .select({ timezone: sites.timezone })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  return site?.timezone ?? 'UTC';
}

/** The warning for one person on one shift, or nothing. */
export function availabilityWarning(
  availability: Availability | undefined,
  target: { readonly workDate: string; readonly startAt: Date; readonly endAt: Date },
  timezone: string,
): ScheduleWarning[] {
  if (!availability) return [];
  const { start, end } = shiftMinutes(target.workDate, target.startAt, target.endAt, timezone);
  const problem = availabilityProblem(availability, target.workDate, start, end);
  return problem ? [{ kind: 'unavailable', text: problem }] : [];
}

export async function availabilityWarnings(
  executor: Executor,
  orgId: string,
  personId: string,
  target: {
    readonly siteId: string;
    readonly workDate: string;
    readonly startAt: Date;
    readonly endAt: Date;
  },
): Promise<ScheduleWarning[]> {
  const found = await loadAvailability(executor, orgId, [personId]);
  if (!found.has(personId)) return [];
  return availabilityWarning(found.get(personId), target, await siteZone(executor, orgId, target.siteId));
}

/* Reading and writing one person ------------------------------------------------------------------ */

async function personFor(
  executor: Executor,
  ctx: DomainContext,
  personId: string,
): Promise<{ readonly access: CrewAccess; readonly self: boolean }> {
  if (!isUuid(personId)) throw notFound('That person');
  const access = crewForAction(await crewAccessFor(ctx), 'person:manage');
  const self = access.linkedPersonId === personId;
  const [found] = await executor
    .select({ homeSiteId: people.homeSiteId })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId), isNull(people.deletedAt)));
  if (!found) throw notFound('That person');
  if (self) return { access, self };
  if (!crewAllows(ctx, access, 'person:manage') || !siteInScope(access, found.homeSiteId))
    throw accessDenied(access.role);
  return { access, self };
}

export const readAvailability = scoped(async function readAvailability(
  ctx: DomainContext,
  personId: string,
): Promise<Availability> {
  await personFor(db, ctx, personId);
  return (await loadAvailability(db, ctx.orgId, [personId])).get(personId) ?? EMPTY;
});

export interface AvailabilityInput {
  readonly days: readonly AvailabilityDay[];
  readonly until?: string | null;
}

/** Checks the days: each weekday once, hours both or neither, end after start. Throws VALIDATION. */
export function cleanAvailability(input: AvailabilityInput): Availability {
  const seen = new Set<number>();
  const days: AvailabilityDay[] = [];
  for (const day of input.days) {
    if (!Number.isInteger(day.weekday) || day.weekday < 0 || day.weekday > 6 || seen.has(day.weekday))
      throw invalid('Each day of the week can be given once.');
    seen.add(day.weekday);
    const from = day.available ? day.fromMinute : null;
    const to = day.available ? day.toMinute : null;
    if ((from === null) !== (to === null))
      throw invalid('Give a start and an end time, or neither.', {
        [`day${day.weekday}`]: 'Give both times, or leave both empty.',
      });
    if (from !== null && to !== null && (from < 0 || to > 1440 || to <= from))
      throw invalid('The end time must be after the start time on the same day.', {
        [`day${day.weekday}`]: 'End after start.',
      });
    days.push({ weekday: day.weekday, available: day.available, fromMinute: from, toMinute: to });
  }
  const until = input.until?.trim() || null;
  if (until && !isRealDate(until)) throw invalid('Pick a real date.', { until: 'Pick a real date.' });
  return { days: days.sort((a, b) => a.weekday - b.weekday), until: days.length > 0 ? until : null };
}

/** Replaces a person's pattern. An empty list clears it (free any time). */
export const setAvailability = scoped(async function setAvailability(
  ctx: DomainContext,
  personId: string,
  input: AvailabilityInput,
): Promise<Availability> {
  const clean = cleanAvailability(input);
  return inTx(async (tx) => {
    const { self } = await personFor(tx, ctx, personId);
    const before = (await loadAvailability(tx, ctx.orgId, [personId])).get(personId) ?? EMPTY;
    await tx
      .delete(personAvailability)
      .where(and(eq(personAvailability.orgId, ctx.orgId), eq(personAvailability.personId, personId)));
    if (clean.days.length > 0) {
      const by = ctx.actorKind === 'user' ? ctx.userId : null;
      await tx.insert(personAvailability).values(
        clean.days.map((day) => ({
          orgId: ctx.orgId,
          personId,
          weekday: day.weekday,
          available: day.available,
          fromMinute: day.fromMinute,
          toMinute: day.toMinute,
          untilDate: clean.until,
          updatedBy: by,
        })),
      );
    }
    await logActivity(tx, ctx, {
      verb: 'person.availability_set',
      entityType: 'person',
      entityId: personId,
      before: { ...before },
      after: { ...clean },
      meta: { self },
    });
    return clean;
  });
});

/**
 * Per shift, the people it does not fit and why (for the pickers on the week grid). Scoped to `orgId`
 * (argument 1): the schedule page calls it directly, and the database guard refuses an unscoped read.
 */
export const unavailableByShift = scoped(async function unavailableByShift(
  executor: Executor,
  orgId: string,
  siteId: string,
  shifts: readonly {
    readonly id: string;
    readonly workDate: string;
    readonly startAt: string | Date;
    readonly endAt: string | Date;
  }[],
  personIds: readonly string[],
): Promise<Record<string, Record<string, string>>> {
  const found = await loadAvailability(executor, orgId, personIds);
  if (found.size === 0 || shifts.length === 0) return {};
  const timezone = await siteZone(executor, orgId, siteId);
  const out: Record<string, Record<string, string>> = {};
  for (const shift of shifts) {
    const target = {
      workDate: shift.workDate,
      startAt: new Date(shift.startAt),
      endAt: new Date(shift.endAt),
    };
    for (const [personId, availability] of found) {
      const [warning] = availabilityWarning(availability, target, timezone);
      if (warning) out[shift.id] = { ...(out[shift.id] ?? {}), [personId]: warning.text };
    }
  }
  return out;
}, 1);

/**
 * Phase 5 seed (docs/crew/SPEC.md section 10, org `kitstak`): attendance and time off, through the real
 * domain functions.
 *   - Time off types: Paid time off, Sick and Unpaid (made on first use).
 *   - Balances for employees: Paid time off from 16 to 48 hours and Sick 24 hours, set once.
 *   - Time off: 3 approved (the story day at MLT1 that covers a shift, so the rollover finds no event; two
 *     days next week at MLT1 over a draft shift, so the schedule warns; three days at KS2 in two weeks) and
 *     2 waiting (a supervisor asking for himself in My work, and one entered for an employee).
 *   - The day rollover runs for each site from the start of last week. It finds the story's lates, early out
 *     and no call no show from the punches Phase 3 made. The seed never writes an attendance event.
 * Idempotent: balances and time off are made once (only while the org has no time off at all); the rollover is
 * safe to run again. Checks at the end tie the story to the events the engine found.
 */
import 'server-only';
import { and, asc, eq, gte, inArray, isNull, lte, ne } from 'drizzle-orm';
import { member } from '@kitstak/db/schema';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  attendanceEvents,
  people,
  publishedAssignments,
  publishedShifts,
  sites,
  timeOffLedger,
  timeOffRequests,
} from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { rolloverSite } from '@/server/domain/attendance-engine';
import { cancelTimeOff, requestTimeOff } from '@/server/domain/time-off';
import { balancesFor, ensureTimeOffTypes } from '@/server/domain/time-off-core';
import { parseOrgRole } from '@/lib/permissions';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import { attendanceStory, type StoryPick } from './attendance-story';

export interface Phase5Summary {
  readonly balancesSet: number;
  readonly timeOffMade: number;
  readonly events: Readonly<Record<string, number>>;
  readonly story: readonly string[];
  readonly checks: readonly string[];
}

type SiteRow = typeof sites.$inferSelect;

async function storyRows(ctx: DomainContext, site: SiteRow, today: string) {
  const from = addDays(weekStartOf(today, site.weekStart), -7);
  return db
    .select({
      personId: publishedAssignments.personId,
      number: people.number,
      workDate: publishedShifts.workDate,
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
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedShifts.siteId, site.id),
        eq(publishedShifts.status, 'active'),
        gte(publishedShifts.workDate, from),
        lte(publishedShifts.workDate, today),
        isNull(people.deletedAt),
      ),
    )
    .orderBy(asc(people.number), asc(publishedShifts.startAt));
}

/** A person's own context, when their person row is linked to a login in the org. */
async function selfContext(ctx: DomainContext, userId: string, name: string): Promise<DomainContext | null> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, ctx.orgId), eq(member.userId, userId)));
  const orgRole = row ? parseOrgRole(row.role) : null;
  return orgRole ? { ...ctx, userId, userName: name, orgRole } : null;
}

export const seedPhase5 = scoped(async function seedPhase5(ctx: DomainContext): Promise<Phase5Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const types = await ensureTimeOffTypes(db, ctx.orgId);
  const pto = types.find((type) => type.code === 'PTO');
  const sick = types.find((type) => type.code === 'SICK');
  if (!pto || !sick) throw new Error('Seed: the default time off types are missing.');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)))
    .orderBy(asc(sites.code));
  const mlt1 = siteRows.find((site) => site.code.toUpperCase() === 'MLT1');
  const ks2 = siteRows.find((site) => site.code.toUpperCase() === 'KS2');
  if (!mlt1) throw new Error('Seed: site MLT1 is missing.');

  // 1. Starting balances for employees, set once.
  const employees = await db
    .select({
      id: people.id,
      number: people.number,
      homeSiteId: people.homeSiteId,
      userId: people.userId,
      firstName: people.firstName,
      lastName: people.lastName,
    })
    .from(people)
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        isNull(people.deletedAt),
        eq(people.kind, 'employee'),
        ne(people.status, 'ended'),
        eq(people.isSample, false),
      ),
    )
    .orderBy(asc(people.number));
  const balances = await balancesFor(
    db,
    ctx.orgId,
    employees.map((row) => row.id),
  );
  const today = todayInZone(mlt1.timezone);
  const rows: (typeof timeOffLedger.$inferInsert)[] = [];
  for (const [index, person] of employees.entries()) {
    const has = balances.get(person.id);
    if (!has?.has(pto.id))
      rows.push({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: pto.id,
        entryDate: addDays(today, -30),
        minutes: (16 + (index % 5) * 8) * 60,
        reason: 'set',
        note: 'Starting balance',
        createdBy: ctx.userId,
      });
    if (!has?.has(sick.id))
      rows.push({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: sick.id,
        entryDate: addDays(today, -30),
        minutes: 24 * 60,
        reason: 'set',
        note: 'Starting balance',
        createdBy: ctx.userId,
      });
  }
  if (rows.length > 0) await db.insert(timeOffLedger).values(rows);

  // 2. Time off, made once.
  const story: StoryPick[] = attendanceStory(await storyRows(ctx, mlt1, today), today);
  const STORY_REASON = 'Family visit, asked a week ahead';
  const [seeded] = await db
    .select({ id: timeOffRequests.id })
    .from(timeOffRequests)
    .where(eq(timeOffRequests.orgId, ctx.orgId))
    .limit(1);
  let made = 0;
  if (!seeded) {
    const home = (site: SiteRow | undefined) =>
      employees.filter((row) => site && row.homeSiteId === site.id && !row.userId);
    const mltPeople = home(mlt1);
    const ksPeople = home(ks2);
    const away = story.find((pick) => pick.role === 'time_off');
    if (away) {
      await requestTimeOff(ctx, {
        personId: away.personId,
        typeId: pto.id,
        startDate: away.workDate,
        endDate: away.workDate,
        reason: STORY_REASON,
        approveNow: true,
        clearShifts: false,
      });
      made += 1;
    }
    const nextWeek = addDays(weekStartOf(today, mlt1.weekStart), 7);
    const storyPeople = new Set(story.map((pick) => pick.personId));
    const free = mltPeople.filter((row) => !storyPeople.has(row.id));
    if (free[0]) {
      // Over a draft shift next week: the schedule shows the warning.
      await requestTimeOff(ctx, {
        personId: free[0].id,
        typeId: pto.id,
        startDate: addDays(nextWeek, 2),
        endDate: addDays(nextWeek, 3),
        reason: 'Moving day',
        approveNow: true,
        clearShifts: false,
      });
      made += 1;
    }
    if (ks2 && ksPeople[1]) {
      const later = addDays(weekStartOf(today, ks2.weekStart), 14);
      await requestTimeOff(ctx, {
        personId: ksPeople[1].id,
        typeId: pto.id,
        startDate: addDays(later, 1),
        endDate: addDays(later, 3),
        reason: 'Vacation',
        approveNow: true,
        clearShifts: false,
      });
      made += 1;
    }
    // Waiting: a supervisor asks for himself in My work, and one entered for an employee.
    const linked = await db
      .select({
        id: people.id,
        userId: people.userId,
        firstName: people.firstName,
        lastName: people.lastName,
      })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt), eq(people.number, '1004')));
    const jonah = linked[0];
    const jonahCtx = jonah?.userId
      ? await selfContext(ctx, jonah.userId, `${jonah.firstName} ${jonah.lastName}`)
      : null;
    if (jonahCtx) {
      await requestTimeOff(jonahCtx, {
        typeId: pto.id,
        startDate: addDays(nextWeek, 4),
        endDate: addDays(nextWeek, 4),
        reason: 'My daughter graduates',
      });
      made += 1;
    }
    if (free[1]) {
      await requestTimeOff(ctx, {
        personId: free[1].id,
        typeId: sick.id,
        startDate: addDays(nextWeek, 1),
        endDate: addDays(nextWeek, 1),
        minutesPerDay: 240,
        reason: 'Doctor visit in the morning',
      });
      made += 1;
    }
  }

  // The story day moves with today's date (`--reset-clock` on a later day): the story time off follows it,
  // so the person away is never also a no call no show (round 1 review: the reseed failed on 2026-12-03).
  const storyAway = story.find((pick) => pick.role === 'time_off');
  if (seeded && storyAway) {
    const approved = await db
      .select({
        id: timeOffRequests.id,
        personId: timeOffRequests.personId,
        startDate: timeOffRequests.startDate,
        endDate: timeOffRequests.endDate,
        reason: timeOffRequests.reason,
      })
      .from(timeOffRequests)
      .where(and(eq(timeOffRequests.orgId, ctx.orgId), eq(timeOffRequests.status, 'approved')));
    const covered = approved.some(
      (row) =>
        row.personId === storyAway.personId &&
        row.startDate <= storyAway.workDate &&
        row.endDate >= storyAway.workDate,
    );
    if (!covered) {
      for (const stale of approved.filter((row) => row.reason === STORY_REASON))
        await cancelTimeOff(ctx, { requestId: stale.id, reason: 'The seed story moved to a new day' });
      await requestTimeOff(ctx, {
        personId: storyAway.personId,
        typeId: pto.id,
        startDate: storyAway.workDate,
        endDate: storyAway.workDate,
        reason: STORY_REASON,
        approveNow: true,
        clearShifts: false,
      });
      made += 1;
    }
  }

  // 3. The day rollover for each site, from the start of last week: the engine finds the events.
  for (const site of siteRows.filter((row) => ['MLT1', 'KS2'].includes(row.code.toUpperCase()))) {
    const from = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
    await db.transaction((tx) => rolloverSite(tx, ctx.orgId, site.id, { from }));
  }

  // 4. Counts and checks.
  const events = await db
    .select({
      personId: attendanceEvents.personId,
      kind: attendanceEvents.kind,
      minutes: attendanceEvents.minutes,
      workDate: attendanceEvents.workDate,
      source: attendanceEvents.source,
    })
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, ctx.orgId),
        isNull(attendanceEvents.deletedAt),
        isNull(attendanceEvents.voidedAt),
      ),
    );
  const counts: Record<string, number> = {};
  for (const event of events) counts[event.kind] = (counts[event.kind] ?? 0) + 1;
  const checks: string[] = [];
  const has = (pick: StoryPick, kind: string, minutes: number | null) =>
    events.some(
      (event) =>
        event.personId === pick.personId &&
        event.workDate === pick.workDate &&
        event.kind === kind &&
        event.source === 'auto' &&
        (minutes === null || event.minutes === minutes),
    );
  for (const pick of story) {
    if (pick.role === 'late' && !has(pick, 'late', pick.minutes))
      checks.push(`late ${pick.minutes} on ${pick.workDate} not found`);
    if (pick.role === 'early_out' && !has(pick, 'early_out', pick.minutes))
      checks.push(`early out on ${pick.workDate} not found`);
    if (pick.role === 'no_show' && !has(pick, 'no_call_no_show', null))
      checks.push(`no call no show on ${pick.workDate} not found`);
    if (
      pick.role === 'time_off' &&
      events.some((event) => event.personId === pick.personId && event.workDate === pick.workDate)
    )
      checks.push(`time off on ${pick.workDate} still has an event`);
  }
  // A balance and a used request add up: the person away on the story day has their starting balance less that day.
  const away = story.find((pick) => pick.role === 'time_off');
  if (away) {
    const ledger = await db
      .select({ minutes: timeOffLedger.minutes, reason: timeOffLedger.reason })
      .from(timeOffLedger)
      .where(
        and(
          eq(timeOffLedger.orgId, ctx.orgId),
          eq(timeOffLedger.personId, away.personId),
          eq(timeOffLedger.typeId, pto.id),
        ),
      );
    const set = ledger
      .filter((entry) => entry.reason === 'set')
      .reduce((sum, entry) => sum + entry.minutes, 0);
    const used = ledger
      .filter((entry) => entry.reason === 'used')
      .reduce((sum, entry) => sum + entry.minutes, 0);
    const total = ledger.reduce((sum, entry) => sum + entry.minutes, 0);
    if (set + used !== total || used >= 0) checks.push('the story time off balance does not add up');
  }
  const waiting = await db
    .select({ id: timeOffRequests.id })
    .from(timeOffRequests)
    .where(and(eq(timeOffRequests.orgId, ctx.orgId), inArray(timeOffRequests.status, ['pending'])));
  return {
    balancesSet: rows.length,
    timeOffMade: made,
    events: counts,
    story: story.map((pick) => `${pick.role} ${pick.workDate}${pick.minutes ? ` ${pick.minutes}m` : ''}`),
    checks: checks.length > 0 ? checks : [`ok (${waiting.length} waiting)`],
  };
});

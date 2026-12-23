/**
 * Time cards in the database (docs/crew/SPEC.md 4.6): `rebuildTimeCards` runs inside every punch,
 * edit and rule write and stores what the pure engine (src/lib/time/card.ts) returns for the
 * person's overtime week, so a rebuild from scratch always matches. The overtime week is the
 * person's home site week, with the home site's rules in force on the week's first day (4.4),
 * counting minutes from every site. Not an entry point: callers check the role first.
 */
import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  breakRules,
  people,
  personPay,
  punchEdits,
  punches,
  siteRules,
  sites,
  timeDays,
  timeSegments,
  weekApprovals,
} from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { buildWeekCard, type CardPunch, type WeekCard } from '@/lib/time/card';
import {
  FEDERAL,
  type BreakKind,
  type BreakRule,
  type RoundIncrement,
  type RoundingMode,
  type RulePreset,
  type RuleSet,
} from '@/lib/time/presets';
import type { PunchKind } from '@/lib/time/segments';
import { secondsToMinutes } from '@/lib/time/round';
import { weekStartOf } from '@/lib/time/zone';
import { publishedPersonShifts } from './schedule-core';
import { timeOffMinutesByDate } from './time-off-days';
import { lockWeekHours } from './week-hours';

export type SiteRuleRecord = typeof siteRules.$inferSelect;
export type PunchRecord = typeof punches.$inferSelect;

export function toRuleSet(
  row: SiteRuleRecord | null | undefined,
  breaks: readonly (typeof breakRules.$inferSelect)[],
): RuleSet {
  if (!row) return FEDERAL;
  return {
    preset: row.preset as RulePreset,
    roundingMode: row.roundingMode as RoundingMode,
    roundIncrementMinutes: (row.roundIncrementMinutes ?? null) as RoundIncrement | null,
    lateGraceMinutes: row.lateGraceMinutes,
    earlyOutGraceMinutes: row.earlyOutGraceMinutes,
    shortBreakPaidUnderMinutes: row.shortBreakPaidUnderMinutes,
    otWeeklyMinutes: row.otWeeklyMinutes ?? null,
    otDailyMinutes: row.otDailyMinutes ?? null,
    dtDailyMinutes: row.dtDailyMinutes ?? null,
    seventhDayRule: row.seventhDayRule,
    breaks: breaks
      .filter((entry) => entry.siteRuleId === row.id)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.nth - b.nth)
      .map((entry): BreakRule => ({
        kind: entry.kind as BreakKind,
        nth: entry.nth,
        afterWorkedMinutes: entry.afterWorkedMinutes,
        minMinutes: entry.minMinutes,
        paid: entry.paid,
        checked: entry.checked,
      })),
  };
}

/** The rule set in force at a site on a date (the newest `effective_from` on or before it). Federal when there is none. */
export async function rulesInForce(
  executor: Executor,
  orgId: string,
  siteId: string,
  date: string,
): Promise<{ readonly id: string | null; readonly rules: RuleSet }> {
  const [row] = await executor
    .select()
    .from(siteRules)
    .where(and(eq(siteRules.orgId, orgId), eq(siteRules.siteId, siteId), lte(siteRules.effectiveFrom, date)))
    .orderBy(desc(siteRules.effectiveFrom))
    .limit(1);
  if (!row) return { id: null, rules: FEDERAL };
  const breaks = await executor
    .select()
    .from(breakRules)
    .where(and(eq(breakRules.orgId, orgId), eq(breakRules.siteRuleId, row.id)));
  return { id: row.id, rules: toRuleSet(row, breaks) };
}

export const toCardPunch = (row: PunchRecord): CardPunch => ({
  id: row.id,
  kind: row.kind as PunchKind,
  breakKind: (row.breakKind ?? null) as BreakKind | null,
  at: row.punchedAt,
  areaId: row.areaId,
  pulseJobId: row.pulseJobId,
  verified: row.verified,
  flags: row.flags,
  insideFence: row.insideFence,
  workDate: row.workDate,
  siteId: row.siteId,
});

export interface PersonWeekBasis {
  readonly personId: string;
  readonly homeSiteId: string;
  readonly timezone: string;
  readonly siteWeekStart: number;
  readonly weekStart: string;
  readonly exempt: boolean;
}

/** The home site week that holds a date, for one person. */
export async function personWeekBasis(
  executor: Executor,
  orgId: string,
  personId: string,
  date: string,
): Promise<PersonWeekBasis | null> {
  const [row] = await executor
    .select({
      homeSiteId: people.homeSiteId,
      timezone: sites.timezone,
      siteWeekStart: sites.weekStart,
      exempt: personPay.overtimeExempt,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .leftJoin(personPay, and(eq(personPay.orgId, people.orgId), eq(personPay.personId, people.id)))
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
  if (!row) return null;
  return {
    personId,
    homeSiteId: row.homeSiteId,
    timezone: row.timezone,
    siteWeekStart: row.siteWeekStart,
    weekStart: weekStartOf(date, row.siteWeekStart),
    exempt: row.exempt ?? false,
  };
}

/** The card the engine builds for one person's week, from the database as it is now (nothing written). */
export async function computeWeekCard(
  executor: Executor,
  orgId: string,
  basis: PersonWeekBasis,
  override?: RuleSet,
): Promise<{
  readonly card: WeekCard;
  readonly rulesId: string | null;
  readonly rules: RuleSet;
  readonly punches: readonly PunchRecord[];
}> {
  const end = addDays(basis.weekStart, 7);
  // One after another: inside a transaction every statement shares one connection.
  const live = await executor
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(punches.personId, basis.personId),
        isNull(punches.supersededAt),
        gte(punches.workDate, basis.weekStart),
        lt(punches.workDate, end),
      ),
    )
    .orderBy(asc(punches.punchedAt));
  const found = override
    ? { id: null, rules: override }
    : await rulesInForce(executor, orgId, basis.homeSiteId, basis.weekStart);
  const shifts = await publishedPersonShifts(executor, orgId, [basis.personId], basis.weekStart, end);
  const edited = await executor
    .selectDistinct({ workDate: punchEdits.workDate })
    .from(punchEdits)
    .where(
      and(
        eq(punchEdits.orgId, orgId),
        eq(punchEdits.personId, basis.personId),
        gte(punchEdits.workDate, basis.weekStart),
        lt(punchEdits.workDate, end),
      ),
    );
  const card = buildWeekCard({
    weekStart: basis.weekStart,
    timeZone: basis.timezone,
    rules: found.rules,
    punches: live.map(toCardPunch),
    shiftDates: new Set(shifts.map((shift) => shift.workDate)),
    exempt: basis.exempt,
    reviewedDates: new Set(edited.map((row) => row.workDate)),
  });
  return { card, rulesId: found.id, rules: found.rules, punches: live };
}

/** Sites whose week starting `weekStart` is approved: their time days are frozen (SPEC 4.6). */
export async function approvedSitesForWeek(
  executor: Executor,
  orgId: string,
  weekStart: string,
): Promise<string[]> {
  const rows = await executor
    .select({ siteId: weekApprovals.siteId })
    .from(weekApprovals)
    .where(
      and(
        eq(weekApprovals.orgId, orgId),
        eq(weekApprovals.weekStart, weekStart),
        eq(weekApprovals.status, 'approved'),
      ),
    );
  return rows.map((row) => row.siteId);
}

/**
 * Rebuilds `time_segments` and `time_days` for the person's overtime week that holds `date`.
 * Runs in the caller's transaction, so a punch and its time card commit together. Days at a site
 * whose week is approved are frozen: approval froze their overtime split, so they are kept as they are.
 */
export async function rebuildTimeCards(
  tx: Executor,
  orgId: string,
  personId: string,
  date: string,
): Promise<WeekCard | null> {
  const basis = await personWeekBasis(tx, orgId, personId, date);
  if (!basis) return null;
  await lockWeekHours(tx, orgId, [basis.weekStart]);
  const { card, rulesId } = await computeWeekCard(tx, orgId, basis);
  const end = addDays(basis.weekStart, 7);
  const frozenSites = await approvedSitesForWeek(tx, orgId, basis.weekStart);
  const frozenDays =
    frozenSites.length > 0
      ? new Set(
          (
            await tx
              .select({ workDate: timeDays.workDate })
              .from(timeDays)
              .where(
                and(
                  eq(timeDays.orgId, orgId),
                  eq(timeDays.personId, personId),
                  gte(timeDays.workDate, basis.weekStart),
                  lt(timeDays.workDate, end),
                  inArray(timeDays.siteId, frozenSites),
                ),
              )
          ).map((row) => row.workDate),
        )
      : new Set<string>();
  const notFrozenSite = <T extends typeof timeSegments.siteId | typeof timeDays.siteId>(column: T) =>
    frozenSites.length > 0 ? notInArray(column, frozenSites) : undefined;
  await tx
    .delete(timeSegments)
    .where(
      and(
        eq(timeSegments.orgId, orgId),
        eq(timeSegments.personId, personId),
        gte(timeSegments.workDate, basis.weekStart),
        lt(timeSegments.workDate, end),
        notFrozenSite(timeSegments.siteId),
      ),
    );
  await tx
    .delete(timeDays)
    .where(
      and(
        eq(timeDays.orgId, orgId),
        eq(timeDays.personId, personId),
        gte(timeDays.workDate, basis.weekStart),
        lt(timeDays.workDate, end),
        notFrozenSite(timeDays.siteId),
      ),
    );
  const live = card.days.filter(
    (day) => !frozenDays.has(day.workDate) && !frozenSites.includes(day.siteId ?? basis.homeSiteId),
  );
  const segmentRows = live.flatMap((day) =>
    day.segments.map((segment) => ({
      orgId,
      personId,
      siteId: day.siteId ?? basis.homeSiteId,
      workDate: day.workDate,
      startAt: segment.startAt,
      endAt: segment.endAt,
      minutes: secondsToMinutes(segment.seconds),
      kind: segment.kind,
      areaId: segment.areaId,
      pulseJobId: segment.pulseJobId,
    })),
  );
  if (segmentRows.length > 0) await tx.insert(timeSegments).values(segmentRows);
  // Approved time off (SPEC 4.8): minutes per type code on the day, and a day of its own when nobody punched.
  const timeOff = await timeOffMinutesByDate(tx, orgId, personId, basis.weekStart, end);
  const punchedDates = new Set(card.days.map((day) => day.workDate));
  const offOnly = frozenSites.includes(basis.homeSiteId)
    ? []
    : [...timeOff.keys()].filter((date) => !punchedDates.has(date) && !frozenDays.has(date)).sort();
  const now = new Date();
  if (offOnly.length > 0) {
    await tx.insert(timeDays).values(
      offOnly.map((date) => ({
        orgId,
        personId,
        workDate: date,
        siteId: basis.homeSiteId,
        weekStart: basis.weekStart,
        timeOffMinutes: timeOff.get(date) ?? {},
        exceptions: [],
        rulesId,
        builtAt: now,
      })),
    );
  }
  if (live.length > 0) {
    await tx.insert(timeDays).values(
      live.map((day) => ({
        orgId,
        personId,
        workDate: day.workDate,
        siteId: day.siteId ?? basis.homeSiteId,
        weekStart: basis.weekStart,
        firstIn: day.firstIn,
        lastOut: day.lastOut,
        roundedIn: day.roundedIn,
        roundedOut: day.roundedOut,
        workedMinutes: day.workedMinutes,
        paidBreakMinutes: day.paidBreakMinutes,
        unpaidBreakMinutes: day.unpaidBreakMinutes,
        regularMinutes: day.regularMinutes,
        otMinutes: day.otMinutes,
        dtMinutes: day.dtMinutes,
        timeOffMinutes: timeOff.get(day.workDate) ?? {},
        exceptions: [...day.exceptions],
        rulesId,
        builtAt: now,
      })),
    );
  }
  return card;
}

/**
 * Rebuilds every person with punches at a site from a date on (after a rule change). Each person's punch lock is taken
 * before their punches are read, so a punch being saved is waited for and counted. `done` holds what was rebuilt and
 * is skipped: a second pass finds only the people the first one could not see. The caller holds `lockAllApprovals`.
 */
export async function rebuildSiteFrom(
  tx: Executor,
  orgId: string,
  siteId: string,
  from: string,
  done: Set<string> = new Set(),
): Promise<number> {
  const rows = await tx
    .selectDistinct({ personId: punches.personId, workDate: punches.workDate })
    .from(punches)
    .innerJoin(people, and(eq(people.orgId, punches.orgId), eq(people.id, punches.personId)))
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(people.homeSiteId, siteId),
        gte(punches.workDate, from),
        isNull(punches.supersededAt),
      ),
    )
    .orderBy(asc(punches.personId), asc(punches.workDate));
  let rebuilt = 0;
  for (const row of rows) {
    const basis = await personWeekBasis(tx, orgId, row.personId, row.workDate);
    if (!basis) continue;
    const key = `${row.personId}:${basis.weekStart}`;
    if (done.has(key)) continue;
    done.add(key);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-punch:${row.personId}`}))`);
    await rebuildTimeCards(tx, orgId, row.personId, row.workDate);
    rebuilt += 1;
  }
  return rebuilt;
}

/** People ids from a list that have any live punch. */
export async function peopleWithPunches(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<Set<string>> {
  if (personIds.length === 0) return new Set();
  const rows = await executor
    .selectDistinct({ personId: punches.personId })
    .from(punches)
    .where(and(eq(punches.orgId, orgId), inArray(punches.personId, [...personIds])));
  return new Set(rows.map((row) => row.personId));
}

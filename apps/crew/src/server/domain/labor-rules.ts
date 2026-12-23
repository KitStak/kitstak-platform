/**
 * Labor rules per site (docs/crew/SPEC.md 4.3 to 4.5, 6.1 `/settings/rules`): a preset or custom
 * rule set with an effective date, rounding, grace times, overtime and break checks, and a live
 * "this week under these rules" preview for one person. Saving rebuilds every time card from the
 * effective date on. Needs `rules:manage` to save; supervisors and up may read.
 */
import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { seesSite } from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { breakRules, people, punches, siteRules, sites } from '@/server/db/schema';
import { conflict, invalid } from '@/server/errors';
import { addDays, formatDate, isRealDate } from '@/lib/dates';
import { BLOCKING_EXCEPTIONS, EXCEPTION_LABELS, type TimeException } from '@/lib/time/card';
import { describeRules, ROUND_INCREMENTS, type BreakRule, type RuleSet } from '@/lib/time/presets';
import { formatClock, weekStartOf } from '@/lib/time/zone';
import { logActivity } from './activity';
import { requireCrew } from './access';
import { inTx, todayInZone, type DomainContext } from './_shared';
import { personName } from './schedule-dto';
import { loadSite, requireSiteScope } from './schedule-core';
import { computeWeekCard, personWeekBasis, rebuildSiteFrom, toRuleSet } from './time-cards';
import { lockAllApprovals, waitForHoursBeingSaved } from './week-hours';

export interface RuleRow {
  readonly id: string;
  readonly effectiveFrom: string;
  readonly rules: RuleSet;
  readonly note: string | null;
  readonly inForce: boolean;
  readonly version: number;
}

export interface SiteRulesDto {
  readonly siteId: string;
  readonly siteName: string;
  readonly timezone: string;
  readonly today: string;
  readonly weekStart: string;
  readonly rows: readonly RuleRow[];
  /** People with punches at this site this week, for the preview picker. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
}

export const listLaborRules = scoped(async function listLaborRules(
  ctx: DomainContext,
): Promise<SiteRulesDto[]> {
  const access = await requireCrew(ctx, 'punch:edit');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(sql`${sites.isDefault} desc`, asc(sites.name));
  const mine = siteRows.filter((site) => seesSite(access, site.id));
  if (mine.length === 0) return [];
  const ruleRows = await db
    .select()
    .from(siteRules)
    .where(
      and(
        eq(siteRules.orgId, ctx.orgId),
        inArray(
          siteRules.siteId,
          mine.map((site) => site.id),
        ),
      ),
    )
    .orderBy(desc(siteRules.effectiveFrom));
  const breaks =
    ruleRows.length > 0
      ? await db
          .select()
          .from(breakRules)
          .where(
            and(
              eq(breakRules.orgId, ctx.orgId),
              inArray(
                breakRules.siteRuleId,
                ruleRows.map((row) => row.id),
              ),
            ),
          )
      : [];
  const out: SiteRulesDto[] = [];
  for (const site of mine) {
    const today = todayInZone(site.timezone);
    const weekStart = weekStartOf(today, site.weekStart);
    const rows = ruleRows.filter((row) => row.siteId === site.id);
    const inForceId = rows.find((row) => row.effectiveFrom <= weekStart)?.id ?? null;
    const worked = await db
      .selectDistinct({
        id: people.id,
        firstName: people.firstName,
        lastName: people.lastName,
        preferredName: people.preferredName,
      })
      .from(punches)
      .innerJoin(people, and(eq(people.orgId, punches.orgId), eq(people.id, punches.personId)))
      .where(
        and(
          eq(punches.orgId, ctx.orgId),
          eq(people.homeSiteId, site.id),
          gte(punches.workDate, addDays(weekStart, -7)),
          lt(punches.workDate, addDays(weekStart, 7)),
          isNull(punches.supersededAt),
        ),
      )
      .limit(200);
    out.push({
      siteId: site.id,
      siteName: site.name,
      timezone: site.timezone,
      today,
      weekStart,
      rows: rows.map((row) => ({
        id: row.id,
        effectiveFrom: row.effectiveFrom,
        rules: toRuleSet(row, breaks),
        note: row.note,
        inForce: row.id === inForceId,
        version: row.version,
      })),
      people: worked
        .map((person) => ({ id: person.id, name: personName(person) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  return out;
});

export interface RulesInput {
  readonly siteId: string;
  readonly effectiveFrom: string;
  readonly rules: RuleSet;
  readonly note?: string | null;
}

/** Checks a rule set and returns it clean, or throws VALIDATION with field messages. Pure. */
export function cleanRules(rules: RuleSet): RuleSet {
  const fields: Record<string, string> = {};
  const whole = (value: number | null, min: number, max: number, key: string, label: string) => {
    if (value === null) return;
    if (!Number.isInteger(value) || value < min || value > max)
      fields[key] = `${label} must be between ${min} and ${max}.`;
  };
  if (
    rules.roundingMode !== 'exact' &&
    !(ROUND_INCREMENTS as readonly number[]).includes(rules.roundIncrementMinutes ?? -1)
  )
    fields.roundIncrementMinutes = 'Pick 5, 6, 10 or 15 minutes.';
  whole(rules.lateGraceMinutes, 0, 120, 'lateGraceMinutes', 'Late grace');
  whole(rules.earlyOutGraceMinutes, 0, 120, 'earlyOutGraceMinutes', 'Early out grace');
  whole(rules.shortBreakPaidUnderMinutes, 0, 120, 'shortBreakPaidUnderMinutes', 'Short break');
  whole(rules.otWeeklyMinutes, 1, 10080, 'otWeeklyMinutes', 'Weekly overtime');
  whole(rules.otDailyMinutes, 1, 1440, 'otDailyMinutes', 'Daily overtime');
  whole(rules.dtDailyMinutes, 1, 1440, 'dtDailyMinutes', 'Daily double time');
  if (
    rules.dtDailyMinutes !== null &&
    rules.otDailyMinutes !== null &&
    rules.dtDailyMinutes <= rules.otDailyMinutes
  )
    fields.dtDailyMinutes = 'Double time must start after daily overtime.';
  const seen = new Set<string>();
  rules.breaks.forEach((rule, index) => {
    const key = `${rule.kind}:${rule.nth}`;
    if (seen.has(key)) fields[`breaks.${index}`] = `There are two ${rule.kind} ${rule.nth} rules. Keep one.`;
    seen.add(key);
    if (
      !Number.isInteger(rule.afterWorkedMinutes) ||
      rule.afterWorkedMinutes < 0 ||
      rule.afterWorkedMinutes > 1440
    )
      fields[`breaks.${index}`] = 'A break must be due between 0 and 24 hours worked.';
    if (!Number.isInteger(rule.minMinutes) || rule.minMinutes < 1 || rule.minMinutes > 240)
      fields[`breaks.${index}`] = 'A break must be 1 to 240 minutes long.';
  });
  if (Object.keys(fields).length > 0) throw invalid(Object.values(fields)[0]!, fields);
  return {
    ...rules,
    roundIncrementMinutes: rules.roundingMode === 'exact' ? null : rules.roundIncrementMinutes,
    breaks: rules.breaks.map((rule): BreakRule => ({ ...rule })),
  };
}

/** Saves a rule set from a date (replacing one saved for that same date) and rebuilds time cards from then on. */
export const saveLaborRules = scoped(async function saveLaborRules(
  ctx: DomainContext,
  input: RulesInput,
): Promise<{ readonly id: string; readonly rebuilt: number }> {
  await requireCrew(ctx, 'rules:manage');
  if (!isRealDate(input.effectiveFrom))
    throw invalid('Pick the date these rules start.', { effectiveFrom: 'Pick a date.' });
  const rules = cleanRules(input.rules);
  const done = new Set<string>();
  const first = await inTx(async (tx) => {
    await lockAllApprovals(tx, ctx.orgId);
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const from = weekStartOf(input.effectiveFrom, site.weekStart);
    const touched = (
      await tx.execute(
        sql`SELECT crew.rule_touches_approved(${ctx.orgId}::uuid, ${site.id}::uuid, ${from}::date)::text AS week`,
      )
    ).rows[0] as { week?: string | null } | undefined;
    if (touched?.week) {
      throw conflict(
        `The week of ${formatDate(touched.week)} is approved for payroll, and these rules would change it. Pick a start date after that week, or ask payroll to reopen it first.`,
      );
    }
    const values = {
      preset: rules.preset,
      roundingMode: rules.roundingMode,
      roundIncrementMinutes: rules.roundIncrementMinutes,
      lateGraceMinutes: rules.lateGraceMinutes,
      earlyOutGraceMinutes: rules.earlyOutGraceMinutes,
      shortBreakPaidUnderMinutes: rules.shortBreakPaidUnderMinutes,
      otWeeklyMinutes: rules.otWeeklyMinutes,
      otDailyMinutes: rules.otDailyMinutes,
      dtDailyMinutes: rules.dtDailyMinutes,
      seventhDayRule: rules.seventhDayRule,
      note: input.note?.trim().slice(0, 300) || null,
    };
    const [row] = await tx
      .insert(siteRules)
      .values({ orgId: ctx.orgId, siteId: site.id, effectiveFrom: from, ...values })
      .onConflictDoUpdate({
        target: [siteRules.orgId, siteRules.siteId, siteRules.effectiveFrom],
        set: { ...values, version: sql`${siteRules.version} + 1`, updatedAt: new Date() },
      })
      .returning({ id: siteRules.id });
    await tx
      .delete(breakRules)
      .where(and(eq(breakRules.orgId, ctx.orgId), eq(breakRules.siteRuleId, row!.id)));
    if (rules.breaks.length > 0)
      await tx
        .insert(breakRules)
        .values(rules.breaks.map((rule) => ({ orgId: ctx.orgId, siteRuleId: row!.id, ...rule })));
    const rebuilt = await rebuildSiteFrom(tx, ctx.orgId, site.id, from, done);
    await logActivity(tx, ctx, {
      verb: 'rules.saved',
      entityType: 'site_rules',
      entityId: row!.id,
      after: { siteId: site.id, effectiveFrom: from, ...values, breaks: rules.breaks.length },
      meta: { rebuilt },
    });
    return { id: row!.id, rebuilt, site, from };
  });
  // Someone's first punch may have been saving meanwhile: it read the old rules, and the rebuild could not see it.
  // The new rules are saved now, so wait for such punches and rebuild only the people missed above (F-187).
  const { site, from } = first;
  // Two days on: a night shift can count for the next day, and another site can be a day ahead.
  const through = weekStartOf(addDays(todayInZone(site.timezone), 2), site.weekStart);
  try {
    await inTx((tx) => waitForHoursBeingSaved(tx, ctx.orgId, from, through));
    const missed = await inTx(async (tx) => {
      await lockAllApprovals(tx, ctx.orgId);
      return rebuildSiteFrom(tx, ctx.orgId, site.id, from, done);
    });
    return { id: first.id, rebuilt: first.rebuilt + missed };
  } catch (error) {
    console.error('[crew] time cards not checked after a rule save', {
      orgId: ctx.orgId,
      siteId: site.id,
      error,
    });
    throw conflict(
      'The rules are saved, but a time card saved at the same moment may still use the old ones. Save the rules once more to update it.',
    );
  }
});

export interface PreviewDay {
  readonly date: string;
  readonly firstIn: string | null;
  readonly lastOut: string | null;
  readonly workedMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly exceptions: readonly {
    readonly code: TimeException;
    readonly label: string;
    readonly blocking: boolean;
  }[];
  readonly why: readonly string[];
}

export interface RulesPreview {
  readonly personName: string;
  readonly weekStart: string;
  readonly days: readonly PreviewDay[];
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly workedMinutes: number;
  readonly now: { readonly regularMinutes: number; readonly otMinutes: number; readonly dtMinutes: number };
  readonly sentences: readonly string[];
}

/** One person's week as it is now and under the rules on the form, side by side. Writes nothing. */
export const previewLaborRules = scoped(async function previewLaborRules(
  ctx: DomainContext,
  input: {
    readonly siteId: string;
    readonly personId: string;
    readonly week?: string | null;
    readonly rules: RuleSet;
  },
): Promise<RulesPreview> {
  const access = await requireCrew(ctx, 'punch:edit');
  requireSiteScope(access, input.siteId);
  const rules = cleanRules(input.rules);
  const site = await loadSite(db, ctx.orgId, input.siteId);
  const date = input.week && isRealDate(input.week) ? input.week : todayInZone(site.timezone);
  const basis = await personWeekBasis(db, ctx.orgId, input.personId, date);
  if (!basis) throw invalid('Pick a person.');
  const [person] = await db
    .select({ firstName: people.firstName, lastName: people.lastName, preferredName: people.preferredName })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, input.personId)));
  const [now, next] = await Promise.all([
    computeWeekCard(db, ctx.orgId, basis),
    computeWeekCard(db, ctx.orgId, basis, rules),
  ]);
  return {
    personName: person ? personName(person) : 'This person',
    weekStart: basis.weekStart,
    days: next.card.days.map((day) => ({
      date: day.workDate,
      firstIn: day.firstIn ? formatClock(day.firstIn, basis.timezone) : null,
      lastOut: day.lastOut ? formatClock(day.lastOut, basis.timezone) : null,
      workedMinutes: day.workedMinutes,
      regularMinutes: day.regularMinutes,
      otMinutes: day.otMinutes,
      dtMinutes: day.dtMinutes,
      exceptions: day.exceptions.map((code) => ({
        code,
        label: EXCEPTION_LABELS[code],
        blocking: (BLOCKING_EXCEPTIONS as readonly string[]).includes(code),
      })),
      why: day.why,
    })),
    regularMinutes: next.card.regularMinutes,
    otMinutes: next.card.otMinutes,
    dtMinutes: next.card.dtMinutes,
    workedMinutes: next.card.workedMinutes,
    now: {
      regularMinutes: now.card.regularMinutes,
      otMinutes: now.card.otMinutes,
      dtMinutes: now.card.dtMinutes,
    },
    sentences: describeRules(rules),
  };
});

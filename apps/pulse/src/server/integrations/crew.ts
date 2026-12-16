/**
 * KitStak Crew reader (docs/crew/SPEC.md 8.2): approved hours and the time clock's labor hours per job,
 * read through `@kitstak/crew-bridge` on the sibling handle. Read only, fail soft: when Crew is not in
 * this workspace's plan, or the crew schema is not in this database, Crew reads as absent.
 * Pulse never writes into `crew.*` itself: the one stamp after "Bring labor classes and wages from Crew"
 * goes through the bridge (`markWagesSentToPulse`), which checks the person's pay right in Crew.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  crewAvailability,
  getClassWages,
  getSuggestedJobHours,
  markWagesSentToPulse,
  listApprovedHours,
  tableExists as crewTableExists,
  type BridgeExecutor,
  type CrewApprovedHours,
  type CrewClassWages,
  type CrewRows,
  type CrewSuggestedJobHours,
} from '@kitstak/crew-bridge';
import { orgSiblingLevel } from '@/server/entitlements';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { siblingDb } from './detect';
import { logSoftFail } from './log';

const crewDb = (): BridgeExecutor => siblingDb as unknown as BridgeExecutor;

/**
 * Check ownership again before a fallback write. A confirmed absence of Crew
 * reopens Pulse. A failed lookup must stop the write, so do not reuse the
 * cached, fail-soft availability checks for reads below.
 */
export const crewOwnsTime = scoped(async function crewOwnsTime(orgId: string): Promise<boolean> {
  const level = await orgSiblingLevel(orgId, ...integration('pulse.labor.from_crew', 'closes_fallback'));
  if (level !== 'full') return false;
  const result = await siblingDb.execute<{ installed: boolean }>(
    sql`select to_regclass('crew.people') is not null
         and to_regclass('crew.week_approvals') is not null as installed`,
  );
  const installed = result.rows[0]?.installed;
  if (typeof installed !== 'boolean') throw new Error('Could not check Crew availability.');
  return installed;
});

/**
 * Crew is in this workspace's plan at full access and its approval tables are in this database.
 * Crew hours close Pulse's manual punches (CR-4 `closes_fallback`), so a view only Crew reads as
 * absent: the punches open again and nothing syncs. Never throws.
 */
export const crewReady = scoped(async function crewReady(ctx: DomainContext): Promise<boolean> {
  try {
    if (
      (await orgSiblingLevel(ctx.orgId, ...integration('pulse.labor.from_crew', 'closes_fallback'))) !==
      'full'
    )
      return false;
    if (!(await crewAvailability(crewDb())).installed) return false;
    return await crewTableExists(crewDb(), 'crew.week_approvals');
  } catch (error) {
    logSoftFail(ctx.orgId, 'crew.ready', error);
    return false;
  }
});

/** Approved Crew hours per person and day in a range (at most 120 days). */
export const crewApprovedHours = scoped(async function crewApprovedHours(
  ctx: DomainContext,
  range: { from: string; to: string },
): Promise<CrewApprovedHours> {
  return listApprovedHours(crewDb(), { orgId: ctx.orgId, from: range.from, to: range.to });
});

/** Labor hours per Pulse job and class at a Pulse site today, from the Crew time clock. */
export const crewSuggestedHours = scoped(async function crewSuggestedHours(
  ctx: DomainContext,
  input: { siteId: string; date: string },
): Promise<CrewRows<CrewSuggestedJobHours>> {
  return getSuggestedJobHours(crewDb(), { orgId: ctx.orgId, pulseSiteId: input.siteId, date: input.date });
});

/** Wage per Crew labor class over the last 8 weeks, for "Bring labor classes and wages from Crew". Needs the pay right in Crew. */
export const crewClassWages = scoped(async function crewClassWages(
  ctx: DomainContext,
  onDate: string,
): Promise<CrewClassWages> {
  return getClassWages(crewDb(), { orgId: ctx.orgId, userId: ctx.userId }, { onDate });
});

/**
 * The one Crew write Pulse makes, through the bridge (SPEC 8.2): stamps `person_wages.sent_to_pulse_at`
 * once the rates are saved here, so Crew stops using its own wages. Never throws; answers the count.
 */
export const crewMarkWagesSent = scoped(async function crewMarkWagesSent(
  ctx: DomainContext,
  crewClassIds: readonly string[],
): Promise<number> {
  try {
    return await markWagesSentToPulse(
      crewDb(),
      { orgId: ctx.orgId, userId: ctx.userId },
      { laborClassIds: crewClassIds },
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'crew.markWagesSent', error);
    return 0;
  }
});

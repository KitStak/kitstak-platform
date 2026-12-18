/**
 * KitStak Crew for the temp agency hours check (docs/ledger/SPEC.md 4.7.3, docs/crew/SPEC.md 8.6). Read
 * only, fail soft.
 *
 * `crewAvailability` says whether Crew can be read for this workspace: Crew is in the org's plan (the
 * `crew` entitlement) and the `crew` schema is in this database. `readAgencyHours`
 * gives the hours Crew approved for one agency and week through `@kitstak/crew-bridge`. Without Crew,
 * on bad input or on any error the answer is `available: false` and the bill shows no comparison.
 *
 * The crew tables have no Ledger policy, so the reads run `asSystem`; every bridge query filters by
 * this workspace's org id.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import {
  crewAvailability as bridgeCrewAvailability,
  getAgencyHours,
  lastAgencyApprovalDay,
  type BridgeExecutor,
} from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import { asSystem, scoped } from '@/server/db/scope';
import { addDays } from '@/lib/dates';
import { isUuid, type DomainContext } from './_shared';

export type CrewAgencyHoursRead =
  | { readonly available: false }
  | {
      readonly available: true;
      /** Approved hours, decimal text with two places ("396.00"). */
      readonly hours: string;
      /** People of this agency with approved hours that week. */
      readonly people: number;
      /** Site weeks of this agency's people that are not approved yet (not counted in `hours`). */
      readonly weeksWaiting: number;
      /**
       * The first day of the Crew week that was read. Crew weeks start on the site's own first day (often
       * Sunday), so a bill "for the week of Monday Nov 23" is read from the Crew week that holds Nov 23.
       */
      readonly crewWeekStart: string;
    };

const OFF = { available: false } as const;
const bridgeDb = (): BridgeExecutor => db as unknown as BridgeExecutor;

function softFail(where: string, error: unknown): void {
  console.error(`[ledger] Crew read failed (${where})`, error instanceof Error ? error.message : error);
}

/**
 * Can Ledger use Crew for this workspace? Never throws. The agency hours check only reads Crew, so it
 * asks `read`, which a view only Crew allows (CR-4); `write` (the strict default) needs full access.
 */
export const crewAvailability = scoped(async function crewAvailability(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<{ readonly available: boolean }> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.crew.agency_hours', use))) === 'off')
      return OFF;
    const state = await asSystem('sibling read: is the crew schema installed (agency hours check)', () =>
      bridgeCrewAvailability(bridgeDb()),
    );
    return { available: state.installed };
  } catch (error) {
    softFail('availability', error);
    return OFF;
  }
});

export const readLastAgencyApprovalDay = scoped(async function readLastAgencyApprovalDay(
  ctx: DomainContext,
  timezone: string,
): Promise<string | null> {
  if (!(await crewAvailability(ctx, 'read')).available) return null;
  return asSystem('sibling read: latest Crew agency approval date in this workspace', () =>
    lastAgencyApprovalDay(bridgeDb(), { orgId: ctx.orgId, timezone }),
  );
});

/**
 * The Crew weeks that can hold the bill's week start, closest first: the same day, then each of the 6
 * days before. Crew stores each site week by its own first day, which need not be the bill's Monday.
 */
export function crewWeekCandidates(weekStart: string): readonly string[] {
  return Array.from({ length: 7 }, (_, back) => addDays(weekStart, -back));
}

/**
 * Hours Crew approved for one temp agency in the Crew week that holds `weekStart`. `available: false`
 * when Crew cannot be read. When Crew has nothing for this agency in any of those weeks, the hours are
 * 0.00 for the bill's own week.
 */
export const readAgencyHours = scoped(async function readAgencyHours(
  ctx: DomainContext,
  input: { readonly vendorId: string; readonly weekStart: string },
): Promise<CrewAgencyHoursRead> {
  if (!isUuid(input.vendorId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.weekStart)) return OFF;
  if (!(await crewAvailability(ctx, 'read')).available) return OFF;
  try {
    for (const candidate of crewWeekCandidates(input.weekStart)) {
      const answer = await asSystem(
        'sibling read: Crew approved agency hours for this workspace (agency hours check)',
        () =>
          getAgencyHours(bridgeDb(), { orgId: ctx.orgId, weekStart: candidate, vendorId: input.vendorId }),
      );
      if (!answer.available) return OFF;
      const row = answer.rows.find((entry) => entry.vendorId === input.vendorId);
      if (row)
        return {
          available: true,
          hours: row.hours,
          people: row.people.length,
          weeksWaiting: row.weeksWaiting,
          crewWeekStart: candidate,
        };
    }
    return { available: true, hours: '0.00', people: 0, weeksWaiting: 0, crewWeekStart: input.weekStart };
  } catch (error) {
    softFail('agency hours', error);
    return OFF;
  }
});

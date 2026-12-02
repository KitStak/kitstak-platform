/**
 * KitStak Crew for the temp agency hours check (docs/ledger/SPEC.md 4.7.3, docs/crew/SPEC.md 8.6). Read
 * only, fail soft.
 *
 * `crewAvailability` says whether Crew can be read for this workspace: the org is let in to Crew (the
 * preview gate, later the entitlement) and the `crew` schema is in this database. `readAgencyHours`
 * gives the hours Crew approved for one agency and week through `@kitstak/crew-bridge`. Without Crew,
 * on bad input or on any error the answer is `available: false` and the bill shows no comparison.
 *
 * The crew tables have no Ledger policy, so the reads run `asSystem`; every bridge query filters by
 * this workspace's org id.
 */
import 'server-only';
import { crewAvailability as bridgeCrewAvailability, getAgencyHours, type BridgeExecutor } from '@kitstak/crew-bridge';
import { previewAccess } from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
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
    };

const OFF = { available: false } as const;
const bridgeDb = (): BridgeExecutor => db as unknown as BridgeExecutor;

function softFail(where: string, error: unknown): void {
  console.error(`[ledger] Crew read failed (${where})`, error instanceof Error ? error.message : error);
}

/** Can Ledger read Crew for this workspace? Never throws. */
export const crewAvailability = scoped(async function crewAvailability(ctx: DomainContext): Promise<{ readonly available: boolean }> {
  try {
    if (previewAccess('crew', ctx.orgId) !== 'full') return OFF;
    const state = await asSystem('sibling read: is the crew schema installed (agency hours check)', () => bridgeCrewAvailability(bridgeDb()));
    return { available: state.installed };
  } catch (error) {
    softFail('availability', error);
    return OFF;
  }
});

/** Hours Crew approved for one temp agency in one week. `available: false` when Crew cannot be read. */
export const readAgencyHours = scoped(async function readAgencyHours(ctx: DomainContext, input: { readonly vendorId: string; readonly weekStart: string }): Promise<CrewAgencyHoursRead> {
  if (!isUuid(input.vendorId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.weekStart)) return OFF;
  if (!(await crewAvailability(ctx)).available) return OFF;
  try {
    const answer = await asSystem('sibling read: Crew approved agency hours for this workspace (agency hours check)', () =>
      getAgencyHours(bridgeDb(), { orgId: ctx.orgId, weekStart: input.weekStart, vendorId: input.vendorId }),
    );
    if (!answer.available) return OFF;
    const row = answer.rows.find((entry) => entry.vendorId === input.vendorId);
    return { available: true, hours: row?.hours ?? '0.00', people: row?.people.length ?? 0, weeksWaiting: row?.weeksWaiting ?? 0 };
  } catch (error) {
    softFail('agency hours', error);
    return OFF;
  }
});

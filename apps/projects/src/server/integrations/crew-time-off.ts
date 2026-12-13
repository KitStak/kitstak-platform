/**
 * Approved time off from KitStak Crew for the workload "Out" days (docs/crew/SPEC.md 8.3).
 *
 * Read through @kitstak/crew-bridge over this app's own database handle. Fails soft: when the org is
 * not entitled to Crew (no Crew in its plan), Crew is not installed, the input is wrong or the read fails,
 * the answer is `available: false` with no days and the workload shows no marks. Only the user ids,
 * dates and full or part day leave Crew: never a time off type or a reason.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { getTimeOff, type BridgeExecutor } from '@kitstak/crew-bridge';
import { orgSiblingLevel } from '@/server/entitlements';
import { db, type Executor } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';

export interface CrewOutDay {
  readonly userId: string;
  readonly date: string;
  readonly fullDay: boolean;
}

export interface CrewTimeOff {
  readonly available: boolean;
  readonly days: readonly CrewOutDay[];
}

/** The longest window one read covers (the bridge allows 120 days). */
export const TIME_OFF_MAX_DAYS = 120;
/** People per read: a workload never shows more. */
export const TIME_OFF_MAX_PEOPLE = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONE: CrewTimeOff = { available: false, days: [] };

export async function readCrewTimeOff(
  ctx: Pick<DomainContext, 'orgId'>,
  input: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
  executor: Executor = db,
): Promise<CrewTimeOff> {
  const userIds = [...new Set(input.userIds.filter((id) => UUID.test(id)))].slice(0, TIME_OFF_MAX_PEOPLE);
  if (userIds.length === 0) return NONE;
  try {
    // Time off is a read: a view only Crew still shows it (CR-4, F-127).
    if ((await orgSiblingLevel(ctx.orgId, ...integration('projects.crew.time_off', 'read'))) === 'off')
      return NONE;
    const answer = await getTimeOff(executor as unknown as BridgeExecutor, {
      orgId: ctx.orgId,
      userIds,
      from: input.from,
      to: input.to,
    });
    if (!answer.available) return NONE;
    const days = answer.rows
      .filter((row): row is typeof row & { userId: string } => row.userId !== null)
      .map((row) => ({ userId: row.userId, date: row.date, fullDay: row.fullDay }));
    return { available: true, days };
  } catch (error: unknown) {
    console.error('[projects] crew time off read failed', error);
    return NONE;
  }
}

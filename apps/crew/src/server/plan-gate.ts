/**
 * The plan gate (docs/billing/CONTRACTS.md section 18), the Pulse file with the word Pulse swapped:
 * one check for route handlers, server actions, cron and device links. Not in the plan: everything
 * is refused. View only: reads pass, every change is refused with one plain sentence.
 */
import 'server-only';
import { orgCrewAccess, type AccessOrg } from '@/server/entitlements';
import { DomainError } from '@/server/errors';

/** The one sentence every refused write shows in view only (billing SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE =
  'Your plan is view only right now. Pick a plan in the Portal to make changes.';
/** The sentence for a call to Crew from a workspace that does not have it in its plan. */
export const PLAN_LOCKED_MESSAGE = 'Crew is not in your plan yet. Add it in the Portal to use it.';

/** Methods that never change data. Everything else is a write. */
export function isPlanSafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
}

/**
 * Throws when the org may not do this. `write: false` is a read (a GET, or an action marked as a
 * read): it passes in view only. `write: true` needs full access.
 */
export async function assertPlanAllows(org: AccessOrg, kind: { readonly write: boolean }): Promise<void> {
  const access = await orgCrewAccess(org);
  if (access === 'locked') throw new DomainError('NOT_ENTITLED', PLAN_LOCKED_MESSAGE);
  if (access === 'read_only' && kind.write) throw new DomainError('plan.read_only', PLAN_READ_ONLY_MESSAGE);
}

/**
 * Background work (docs/architecture/SUBSCRIPTION_LIFECYCLE.md LC-2): a job that writes, sends
 * mail or calls outside runs for a workspace only while Crew is at full access. View only and
 * locked workspaces are skipped, with a log line. A failed access read skips the workspace too
 * (fails closed) and never throws, so one workspace never stops the others.
 */
export async function jobMayRun(org: AccessOrg, job: string): Promise<boolean> {
  try {
    const access = await orgCrewAccess(org);
    if (access === 'full') return true;
    console.info(`[crew] ${job} skipped: Crew is ${access} for this workspace`, { orgId: org.id });
    return false;
  } catch (error) {
    console.error(`[crew] ${job} skipped: the access read failed`, {
      orgId: org.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

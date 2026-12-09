/**
 * The plan gate (docs/billing/CONTRACTS.md section 18), the Pulse file with Ledger's sentences:
 * one check for route handlers, server actions, cron, public links and API tokens. Not in the plan:
 * everything is refused. View only: reads pass, every change is refused with one plain sentence.
 */
import 'server-only';
import { orgLedgerAccess } from '@/server/entitlements';
import { DomainError } from '@/server/errors';

/** The one sentence every refused write shows in view only (billing SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE =
  'Your plan is view only right now. Pick a plan in the Portal to make changes.';
/** The sentence for a call to Ledger from a workspace that does not have it in its plan. */
export const PLAN_LOCKED_MESSAGE = 'Ledger is not in your plan yet. Add it in the Portal to use it.';

/** Methods that never change data. Everything else is a write. */
export function isPlanSafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
}

/**
 * Throws when the org may not do this. `write: false` is a read (a GET, a file download, or an
 * action marked as a read): it passes in view only. `write: true` needs full access.
 */
export async function assertPlanAllows(
  org: { readonly id: string | null | undefined },
  kind: { readonly write: boolean },
): Promise<void> {
  const access = await orgLedgerAccess(org);
  if (access === 'locked') throw new DomainError('NOT_ENTITLED', PLAN_LOCKED_MESSAGE);
  if (access === 'read_only' && kind.write) throw new DomainError('plan.read_only', PLAN_READ_ONLY_MESSAGE);
}

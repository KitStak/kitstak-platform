/**
 * Projects's plan gate (docs/billing/CONTRACTS.md section 18): a binding of `createPlanGate` from
 * `@kitstak/entitlements/plan-gate`, where the rule and the words live. This file only says what is
 * Projects's own: its name, its access check, its error class and the `NOT_ENTITLED` code.
 * Kept apart from `plan.ts` so the hot path loads no billing code.
 */
import 'server-only';
import { createPlanGate } from '@kitstak/entitlements/plan-gate';
import { orgProjectsAccess } from '@/server/entitlements';
import { DomainError } from '@/server/errors';

const gate = createPlanGate({
  appName: 'Projects',
  lockedCode: 'NOT_ENTITLED',
  access: (orgId: string) => orgProjectsAccess(orgId),
  refuse: (code, message) => new DomainError(code, message),
});

/** The one sentence every refused write shows in view only (billing SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE = gate.PLAN_READ_ONLY_MESSAGE;
/** The sentence for a call to Projects from a workspace that does not have it in its plan. */
export const PLAN_LOCKED_MESSAGE = gate.PLAN_LOCKED_MESSAGE;

/** Methods that never change data. Everything else is a write. */
export { isSafeMethod as isPlanSafeMethod } from '@kitstak/auth/request-guards';

/**
 * Throws when the org may not do this. `write: false` is a read (a GET, a file download, or an
 * action marked as a read): it passes in view only. `write: true` needs full access.
 */
export async function assertPlanAllows(orgId: string, kind: { readonly write: boolean }): Promise<void> {
  return gate.assertPlanAllows(orgId, kind);
}

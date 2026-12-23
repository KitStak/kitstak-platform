/**
 * Ledger's plan gate (docs/billing/CONTRACTS.md section 18): a binding of `createPlanGate` from
 * `@kitstak/entitlements/plan-gate`, where the rule and the words live. This file only says what is
 * Ledger's own: its name, its access check, its error class and the `NOT_ENTITLED` code.
 * An org with no id is locked (`orgLedgerAccess`).
 */
import 'server-only';
import { createPlanGate } from '@kitstak/entitlements/plan-gate';
import { orgLedgerAccess } from '@/server/entitlements';
import { DomainError } from '@/server/errors';

const gate = createPlanGate({
  appName: 'Ledger',
  lockedCode: 'NOT_ENTITLED',
  access: (org: { readonly id: string | null | undefined }) => orgLedgerAccess(org),
  refuse: (code, message) => new DomainError(code, message),
});

/** The one sentence every refused write shows in view only (billing SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE = gate.PLAN_READ_ONLY_MESSAGE;
/** The sentence for a call to Ledger from a workspace that does not have it in its plan. */
export const PLAN_LOCKED_MESSAGE = gate.PLAN_LOCKED_MESSAGE;

/** Methods that never change data. Everything else is a write. */
export { isSafeMethod as isPlanSafeMethod } from '@kitstak/auth/request-guards';

/**
 * Throws when the org may not do this. `write: false` is a read (a GET, a file download, or an
 * action marked as a read): it passes in view only. `write: true` needs full access.
 */
export async function assertPlanAllows(
  org: { readonly id: string | null | undefined },
  kind: { readonly write: boolean },
): Promise<void> {
  return gate.assertPlanAllows(org, kind);
}

/**
 * The plan gate every app mounts (docs/billing/CONTRACTS.md section 18): one check for route
 * handlers, server actions, cron, device and public links. Not in the plan: everything is refused.
 * View only: reads pass, every change is refused with one plain sentence. Full access passes.
 *
 * The rule and the words live here once. What differs per app stays an explicit parameter of
 * `createPlanGate`: the app's name in the locked sentence, how the app reads its own access level,
 * the error code of the locked answer, and the app's own error class.
 *
 * A failed entitlement read is not handled here: whatever `access` throws is thrown on as it is,
 * so the gate never opens and never answers "not in your plan" for a database hiccup.
 *
 * No runtime imports, so route wrappers, page guards, client code and tests can all share it.
 */
import type { ModuleAccess } from './read';

/** The one sentence every refused write shows in view only (billing SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE =
  'Your plan is view only right now. Pick a plan in the Portal to make changes.';

/** The error code of a write refused in view only, the same in every app. */
export const PLAN_READ_ONLY_CODE = 'plan.read_only';

/** The sentence for a call to an app from a workspace that does not have it in its plan. */
export function planLockedMessage(appName: string): string {
  return `${appName} is not in your plan yet. Add it in the Portal to use it.`;
}

export interface PlanGateOptions<Org, LockedCode extends string> {
  /** The app's name as the locked sentence shows it ("Crew", "Ledger", "Projects", "Pulse"). */
  readonly appName: string;
  /** The error code of the locked answer (`NOT_ENTITLED` in Crew, Ledger, Projects and Pulse). */
  readonly lockedCode: LockedCode;
  /** The app's own access check. What it throws is thrown on unchanged. */
  readonly access: (org: Org) => Promise<ModuleAccess>;
  /** Builds the app's own error (its `DomainError`), so the app's envelope and status apply. */
  readonly refuse: (code: LockedCode | typeof PLAN_READ_ONLY_CODE, message: string) => Error;
}

export interface PlanGate<Org> {
  readonly PLAN_READ_ONLY_MESSAGE: string;
  readonly PLAN_LOCKED_MESSAGE: string;
  /**
   * Throws when the org may not do this. `write: false` is a read (a GET, a file download, or an
   * action marked as a read): it passes in view only. `write: true` needs full access.
   */
  readonly assertPlanAllows: (org: Org, kind: { readonly write: boolean }) => Promise<void>;
}

export function createPlanGate<Org, LockedCode extends string>(
  options: PlanGateOptions<Org, LockedCode>,
): PlanGate<Org> {
  const lockedMessage = planLockedMessage(options.appName);
  return {
    PLAN_READ_ONLY_MESSAGE,
    PLAN_LOCKED_MESSAGE: lockedMessage,
    async assertPlanAllows(org, kind) {
      const access = await options.access(org);
      if (access === 'locked') throw options.refuse(options.lockedCode, lockedMessage);
      if (access === 'read_only' && kind.write)
        throw options.refuse(PLAN_READ_ONLY_CODE, PLAN_READ_ONLY_MESSAGE);
    },
  };
}

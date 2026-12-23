/**
 * The plan gate's fixed words and its method rule (docs/billing/CONTRACTS.md section 18), bound from
 * `@kitstak/entitlements/plan-gate`, where the words live. That module and the method rule have no
 * server imports, so `withApi`, the page guard, client code and tests can all share them.
 *
 * The CRM mounts no `createPlanGate`: `withApi` in `api.ts` builds the two 402 envelopes itself,
 * with the CRM's own locked code (`entitlement.missing`, where the other apps say `NOT_ENTITLED`).
 */
import {
  PLAN_READ_ONLY_CODE as SHARED_READ_ONLY_CODE,
  PLAN_READ_ONLY_MESSAGE as SHARED_READ_ONLY_MESSAGE,
  planLockedMessage,
} from '@kitstak/entitlements/plan-gate';

/** The one sentence every refused write shows in view only (SPEC 9.4). */
export const PLAN_READ_ONLY_MESSAGE = SHARED_READ_ONLY_MESSAGE;
/** The sentence for an API call to an app that is not in the plan. */
export const PLAN_LOCKED_MESSAGE = planLockedMessage('CRM');

/** Error codes of the two fixed 402 envelopes. */
export const PLAN_READ_ONLY_CODE = SHARED_READ_ONLY_CODE;
export const PLAN_LOCKED_CODE = 'entitlement.missing';

/** Methods that never change data. Everything else is a write. */
export { isSafeMethod as isPlanSafeMethod } from '@kitstak/auth/request-guards';

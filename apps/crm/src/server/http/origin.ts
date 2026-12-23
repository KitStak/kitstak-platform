/**
 * CSRF defence for cookie-authenticated mutations: the request must come from a trusted
 * origin. Pure function, used by both `src/proxy.ts` and `withApi`.
 *
 * The decision is `originDecision` from `@kitstak/auth/request-guards`, the one origin rule of
 * every KitStak app. This file binds it to the CRM: the three rules the CRM holds tighter than the
 * default (`CRM_ORIGIN_RULES`) and the reason text that `withApi` and the proxy put in the 403.
 */
import {
  isSafeMethod,
  originDecision,
  type OriginRefusal,
  type OriginRules,
} from '@kitstak/auth/request-guards';

export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isMutatingMethod(method: string): boolean {
  return !isSafeMethod(method);
}

export type OriginCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Where the CRM is stricter than the default rules of the shared guard. */
const CRM_ORIGIN_RULES: OriginRules = {
  withoutOrigin: 'same-origin-only',
  refuseOpaqueOrigin: true,
  refuseUnreadableUrl: true,
};

function refusalReason(refusal: OriginRefusal): string {
  switch (refusal.reason) {
    case 'unreadable_url':
      return 'Invalid request URL';
    case 'opaque_origin':
      return 'Opaque origin';
    case 'untrusted_origin':
      return `Untrusted origin ${refusal.origin}`;
    case 'cross_site':
      return `Cross-site request (${refusal.fetchSite})`;
  }
}

/**
 * Rules (for mutating methods only):
 * - `Origin` present → must equal the request's own origin or a trusted origin.
 * - `Origin` absent  → allowed only when `Sec-Fetch-Site` is absent or same-origin/none
 *   (non-browser clients such as server-to-server calls send neither header; browsers always
 *   send `Origin` on cross-origin POST/PUT/PATCH/DELETE).
 */
export function checkRequestOrigin(
  method: string,
  headers: Headers,
  requestUrl: string,
  trustedOrigins: readonly string[],
): OriginCheck {
  if (!isMutatingMethod(method)) return { ok: true };
  const decision = originDecision(
    { method, url: requestUrl, headers },
    { ...CRM_ORIGIN_RULES, trusted: () => trustedOrigins },
  );
  return decision.allowed ? { ok: true } : { ok: false, reason: refusalReason(decision) };
}

/**
 * The origin and CORS rules the KitStak app APIs share. Pure functions on a Fetch `Request`, with no
 * Next.js or database import, so route wrappers, kiosk routes and tests use the same rules.
 *
 *  - `isAllowedOrigin(request, trusted)`      the request comes from this app or a trusted origin
 *  - `isAllowedWriteOrigin(request, trusted)` the same, with GET, HEAD and OPTIONS always allowed
 *  - `corsHeaders(request, trusted)`          credentialed CORS headers for a trusted origin only
 *
 * Each app keeps its own error: it calls these and throws its `DomainError('FORBIDDEN', ...)`, for
 * which `CROSS_SITE_WRITE_MESSAGE` is the shared copy.
 *
 * Used by the API wrappers (`server/http/api.ts`) and kiosk routes of Pulse, Ledger, Crew and
 * Projects. CRM (`server/http/origin.ts`) and WMS (`server/auth/origin.ts`) keep their own stricter
 * checks for now.
 */

/** The copy for a write refused by the origin check. */
export const CROSS_SITE_WRITE_MESSAGE =
  'This request came from a site that is not allowed to change your data.';

/** The app's trusted sibling origins (its `trustedOrigins()` from `server/env.ts`). */
export type TrustedOrigins = () => readonly string[];

/** Preserve the caller's app-specific domain error and never expose parser details. */
export function jsonReader(invalid: (message: string) => Error) {
  return async (request: Request): Promise<unknown> => {
    try {
      return await request.json();
    } catch {
      throw invalid('The request body must be valid JSON.');
    }
  };
}

export function boolParam(value: string | null, fallback: boolean): boolean {
  return value === null ? fallback : value === '1' || value === 'true';
}

/** GET, HEAD and OPTIONS change nothing and skip the write checks. */
export function isSafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
}

/** The trusted origins, or none when the app cannot read them (a missing env value). */
function readTrusted(trusted: TrustedOrigins | undefined): readonly string[] {
  if (!trusted) return [];
  try {
    return trusted();
  } catch {
    return [];
  }
}

/**
 * True when the request comes from this app's own origin or a trusted one, whatever its method:
 *
 *  - `Origin` present: it must be the request's own origin or one of `trusted`. An opaque
 *    `Origin: null` is neither, so it is refused.
 *  - `Origin` absent: refused only when the browser marks it `Sec-Fetch-Site: cross-site`. Server
 *    to server calls send neither header and pass; they carry no one's cookies.
 *
 * Leave `trusted` out for a route that only this app's own pages may call (kiosks, uploads).
 */
export function isAllowedOrigin(request: Request, trusted?: TrustedOrigins): boolean {
  const origin = request.headers.get('origin');
  if (origin) return origin === new URL(request.url).origin || readTrusted(trusted).includes(origin);
  return request.headers.get('sec-fetch-site') !== 'cross-site';
}

/** The CSRF check for an API route: writes must pass `isAllowedOrigin`; reads always pass. */
export function isAllowedWriteOrigin(request: Request, trusted?: TrustedOrigins): boolean {
  return isSafeMethod(request.method) || isAllowedOrigin(request, trusted);
}

/**
 * Credentialed CORS headers for a request from a trusted origin, and none for any other origin
 * (the browser then keeps the answer from the calling page).
 */
export function corsHeaders(request: Request, trusted: TrustedOrigins): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !readTrusted(trusted).includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}
export const PLAN_READ_ONLY_MESSAGE =
  'Your plan is view only right now. Pick a plan in the Portal to make changes.';

/** Billing contract 18. Resolve the app-specific entitlement on each request. */
export function planGate<Org>(
  name: string,
  resolve: (org: Org) => Promise<'full' | 'read_only' | 'locked'>,
  error: (code: 'NOT_ENTITLED' | 'plan.read_only', message: string) => Error,
) {
  const PLAN_LOCKED_MESSAGE = name + ' is not in your plan yet. Add it in the Portal to use it.';
  async function assertPlanAllows(org: Org, kind: { readonly write: boolean }): Promise<void> {
    const access = await resolve(org);
    if (access === 'full') return;
    if (access === 'read_only') {
      if (kind.write) throw error('plan.read_only', PLAN_READ_ONLY_MESSAGE);
      return;
    }
    throw error('NOT_ENTITLED', PLAN_LOCKED_MESSAGE);
  }
  return { PLAN_LOCKED_MESSAGE, assertPlanAllows };
}

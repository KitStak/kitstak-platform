/**
 * The origin and CORS rules the KitStak app APIs share. Pure functions on a Fetch `Request`, with no
 * Next.js or database import, so route wrappers, kiosk routes and tests use the same rules.
 *
 *  - `originDecision(request, rules)`         the one origin decision, with the reason for a refusal
 *  - `writeOriginDecision(request, rules)`    the same, with GET, HEAD and OPTIONS always allowed
 *  - `isAllowedOrigin(request, trusted)`      the request comes from this app or a trusted origin
 *  - `isAllowedWriteOrigin(request, trusted)` the same, with GET, HEAD and OPTIONS always allowed
 *  - `corsHeaders(request, trusted)`          credentialed CORS headers for a trusted origin only
 *  - `sendsJson(request)`                     the body is declared as `application/json` (Crew, Ledger)
 *
 * Each app keeps its own error: it calls these and throws its `DomainError('FORBIDDEN', ...)`, for
 * which `CROSS_SITE_WRITE_MESSAGE` is the shared copy.
 *
 * Every app decides here. Pulse, Ledger, Crew and Projects use the default rules through
 * `isAllowedOrigin` and `isAllowedWriteOrigin` in their API wrappers (`server/http/api.ts`) and
 * kiosk routes. CRM (`server/http/origin.ts`) and WMS (`server/auth/origin.ts`) call
 * `originDecision` with the `OriginRules` that reproduce the rules they had before they moved
 * here, and keep their own refusal codes and messages.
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

/** The content type is `application/json`, with or without parameters. `application/jsonp` is not. */
export function sendsJson(request: Request): boolean {
  return /^application\/json\b/i.test(request.headers.get('content-type') ?? '');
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

/** What the origin rules read: a Fetch `Request`, or its method, URL and headers. */
export interface OriginRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
}

/**
 * How one app's rules differ from the default ones. Every field is off by default, and the default
 * is what `isAllowedOrigin` documents. Each one exists because an app had that rule before it moved
 * here; none is a recommendation.
 */
export interface OriginRules {
  /** The origins allowed besides the app's own. Left out, only the app itself is allowed. */
  readonly trusted?: TrustedOrigins;
  /**
   * Recognise the app by this host (`host:port`) instead of by the origin of the request URL: an
   * `Origin` is the app's own when its host equals this one, whatever its scheme. `null` (the host
   * is unknown) matches no `Origin`. The request URL is then never parsed. (WMS, which reads the
   * host from `Host` or `X-Forwarded-Host`.)
   */
  readonly appHost?: string | null;
  /** `Sec-Fetch-Site: cross-site` refuses the request even when its `Origin` is allowed. (WMS) */
  readonly crossSiteBeatsOrigin?: boolean;
  /**
   * With no `Origin`, pass only `Sec-Fetch-Site: same-origin`, `none` or no such header. The default
   * refuses `cross-site` alone, so `same-site` and unknown values pass. (CRM)
   */
  readonly withoutOrigin?: 'refuse-cross-site' | 'same-origin-only';
  /** Refuse `Origin: null` even when the trusted list holds the string `null`. (CRM) */
  readonly refuseOpaqueOrigin?: boolean;
  /**
   * Refuse a request whose URL cannot be parsed, before any header is read. By default the URL is
   * parsed only to compare it with an `Origin`, and a URL that cannot be parsed throws. (CRM)
   */
  readonly refuseUnreadableUrl?: boolean;
}

/** Why a request was refused. `origin` and `fetchSite` are the header values that refused it. */
export type OriginRefusal =
  | { readonly allowed: false; readonly reason: 'unreadable_url' }
  | { readonly allowed: false; readonly reason: 'opaque_origin'; readonly origin: 'null' }
  | { readonly allowed: false; readonly reason: 'untrusted_origin'; readonly origin: string }
  | { readonly allowed: false; readonly reason: 'cross_site'; readonly fetchSite: string };

export type OriginDecision = { readonly allowed: true } | OriginRefusal;

const ALLOWED: OriginDecision = { allowed: true };

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * The origin decision for a request, whatever its method. With no `rules` beyond `trusted`:
 *
 *  - `Origin` present: it must be the request's own origin or one of `trusted`. An opaque
 *    `Origin: null` is neither, so it is refused.
 *  - `Origin` absent: refused only when the browser marks it `Sec-Fetch-Site: cross-site`. Server
 *    to server calls send neither header and pass; they carry no one's cookies.
 *
 * `Referer` is never read. `OriginRules` lists what an app may tighten or change.
 */
export function originDecision(request: OriginRequest, rules: OriginRules = {}): OriginDecision {
  let ownOrigin: string | undefined;
  if (rules.refuseUnreadableUrl) {
    try {
      ownOrigin = new URL(request.url).origin;
    } catch {
      return { allowed: false, reason: 'unreadable_url' };
    }
  }

  const fetchSite = request.headers.get('sec-fetch-site');
  if (rules.crossSiteBeatsOrigin && fetchSite === 'cross-site')
    return { allowed: false, reason: 'cross_site', fetchSite };

  const origin = request.headers.get('origin');
  if (origin) {
    if (origin === 'null' && rules.refuseOpaqueOrigin)
      return { allowed: false, reason: 'opaque_origin', origin };
    const own =
      rules.appHost !== undefined
        ? rules.appHost !== null && hostOf(origin) === rules.appHost
        : origin === (ownOrigin ?? new URL(request.url).origin);
    if (own || readTrusted(rules.trusted).includes(origin)) return ALLOWED;
    return origin === 'null'
      ? { allowed: false, reason: 'opaque_origin', origin }
      : { allowed: false, reason: 'untrusted_origin', origin };
  }

  const refused =
    rules.withoutOrigin === 'same-origin-only'
      ? Boolean(fetchSite) && fetchSite !== 'same-origin' && fetchSite !== 'none'
      : fetchSite === 'cross-site';
  return refused && fetchSite ? { allowed: false, reason: 'cross_site', fetchSite } : ALLOWED;
}

/** The CSRF decision for an API route: writes must pass `originDecision`; reads always pass. */
export function writeOriginDecision(request: OriginRequest, rules: OriginRules = {}): OriginDecision {
  return isSafeMethod(request.method) ? ALLOWED : originDecision(request, rules);
}

/**
 * True when the request comes from this app's own origin or a trusted one, whatever its method:
 * `originDecision` with the default rules.
 *
 * Leave `trusted` out for a route that only this app's own pages may call (kiosks, uploads).
 */
export function isAllowedOrigin(request: Request, trusted?: TrustedOrigins): boolean {
  return originDecision(request, { trusted }).allowed;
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

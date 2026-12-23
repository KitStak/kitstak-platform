/**
 * Next 16 Proxy (formerly middleware) — optimistic edge checks only:
 * pages without a `kitstak.session_token` cookie redirect to /login?next=…, which then goes to the
 * Portal sign in page, the one front door (`server/http/front-door.ts`); APIs get a 401 envelope. Real verification (Better Auth `core.session`) happens server-side in
 * `getSessionUser()` / `defineRoute()`. The `ks_csrf` double-submit cookie is retired
 * (blueprint §1.4): Better Auth guards /api/auth/*, `defineRoute` keeps the same-origin
 * check for every other mutation.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { extractThemeHandoff, THEME_COOKIE, THEME_COOKIE_MAX_AGE_SECONDS } from '@kitstak/ui/theme';
import { hasKitstakSessionCookie } from '@kitstak/auth/session-cookie';
import { documentStatusFor, isDocumentRequest, STATUS_PAGES } from '@/server/http/status-gates';
import { landingRedirectFor } from '@/server/http/landing-gate';
import { frontDoorRedirectFor, isFrontDoorPath } from '@/server/http/front-door';

const PUBLIC_PREFIXES: readonly string[] = [
  '/login',
  '/forgot-password',
  '/reset-password',
  '/api/auth/',
  '/api/health',
  '/api/cron/',
  '/_next/',
];
// /api/admin/bootstrap guards itself (BOOTSTRAP_ENABLED + Bearer CRON_SECRET); it runs before any user exists.
const PUBLIC_EXACT: readonly string[] = ['/favicon.ico', '/api/auth', '/robots.txt', '/api/admin/bootstrap'];
/** Static assets (anything with a file extension). */
const STATIC_ASSET_RE = /\.[a-zA-Z0-9]+$/;

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.includes(pathname) || STATIC_ASSET_RE.test(pathname)) return true;
  return PUBLIC_PREFIXES.some(
    (prefix) => pathname.startsWith(prefix) || pathname === prefix.replace(/\/$/, ''),
  );
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;

  // Cross-app theme handoff: persist a theme carried by a sibling-app link (`ks-theme`
  // param) to the cookie and redirect to the clean URL, BEFORE the auth gate so the
  // param never leaks into `/login?next=` round-trips.
  if (request.method === 'GET' && !pathname.startsWith('/api/') && !STATIC_ASSET_RE.test(pathname)) {
    const handoff = extractThemeHandoff(request.nextUrl);
    if (handoff) {
      const response = NextResponse.redirect(handoff.cleanUrl);
      response.cookies.set(THEME_COOKIE, handoff.theme, {
        path: '/',
        maxAge: THEME_COOKIE_MAX_AGE_SECONDS,
        sameSite: 'lax',
      });
      return response;
    }
  }

  const hasSession = hasKitstakSessionCookie(request);

  // One front door: the WMS sign in and "Forgot password" pages go to the Portal's, which has
  // every way in (see front-door.ts for the few cases that keep the WMS page).
  if (isDocumentRequest(request.method, request.headers) && isFrontDoorPath(pathname)) {
    const door = await frontDoorRedirectFor(
      pathname,
      request.nextUrl.searchParams,
      request.headers,
      hasSession,
    );
    if (door) return NextResponse.redirect(new URL(door, request.url));
  }

  if (
    hasSession &&
    isDocumentRequest(request.method, request.headers) &&
    !pathname.startsWith('/api/') &&
    !isPublicPath(pathname)
  ) {
    // No warehouse yet, or the WMS is not in the plan: go to the right screen before any page
    // renders (see landing-gate.ts). The (app) layout keeps the same redirect as a backstop.
    const landing = await landingRedirectFor(pathname, request.headers);
    if (landing) {
      const target = request.nextUrl.clone();
      target.pathname = landing;
      target.search = '';
      return NextResponse.redirect(target);
    }
  }
  if (hasSession && isDocumentRequest(request.method, request.headers)) {
    // Real 403/404 statuses for document loads: a page built with that status, at the same address.
    const status = await documentStatusFor(pathname, undefined, request.headers);
    if (status) {
      const target = request.nextUrl.clone();
      target.pathname = STATUS_PAGES[status];
      return NextResponse.rewrite(target);
    }
  }
  if (isPublicPath(pathname) || hasSession) {
    return NextResponse.next();
  }
  if (pathname.startsWith('/api/')) {
    // The API error contract, written out: this file runs before every request and stays small.
    const code = 'UNAUTHENTICATED';
    return NextResponse.json(
      { success: false, error: { code, message: 'Authentication required' }, code },
      { status: 401 },
    );
  }
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = '/login';
  loginUrl.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};

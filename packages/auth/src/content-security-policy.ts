/**
 * The Content-Security-Policy the KitStak apps with a per request nonce share: CRM, Crew, Ledger
 * and Pulse. Pure, with no Next.js, server or environment import, so each app's `src/proxy.ts` can
 * use it through that app's `server/http/csp.ts`.
 *
 * Scripts run only with the nonce of the request (`strict-dynamic` lets a trusted script load the
 * next chunk). `unsafe-eval` and websockets are for `next dev` only: React needs eval for its debug
 * tools and hot reload needs a socket. `style-src 'unsafe-inline'` covers the inline `style`
 * attributes that Radix, dnd-kit, charts, motion and the virtual lists write; it never allows a
 * script.
 *
 * What an app really loads: its own scripts, styles and fonts (Inter is served from the app's
 * origin by `next/font`), `data:` and `blob:` images, people's avatars (any https address), and
 * fetches to its own origin (`/api/v1`, `/api/auth`). Links to the other apps are plain page moves,
 * so they need no entry here. Anything else an app must reach is passed as a connect source.
 *
 * The environment is read by the app, not here: the app's binding passes NEXT_PUBLIC_PORTAL_URL to
 * `portalConnectSources` and its proxy passes whether this is `next dev`.
 */

/** The request header a server component reads the nonce from (the app's `src/app/layout.tsx`). */
export const NONCE_HEADER = 'x-nonce';

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The Portal origin, for `connect-src`: the shared app switcher (`@kitstak/ui/app-switcher`) asks
 * the Portal search from the app's page. `url` is the app's NEXT_PUBLIC_PORTAL_URL; when it is not
 * set the default is the same as in the env schema. An address that is not a URL gives no source.
 */
export function portalConnectSources(url: string | undefined): readonly string[] {
  try {
    return [new URL(url ?? 'http://localhost:3300').origin];
  } catch {
    return [];
  }
}

export function buildContentSecurityPolicy(
  nonce: string,
  isDev: boolean,
  connectSources: readonly string[] = [],
): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'blob:', 'data:', 'https:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...connectSources, ...(isDev ? ['ws:', 'wss:'] : [])],
    'media-src': ["'self'", 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'frame-src': ["'none'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'manifest-src': ["'self'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  if (!isDev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

/**
 * Policy for the one HTML answer that is not a Next page: a report to print, sent by an API route
 * (`htmlResponse` in Crew, Ledger and Pulse). The page is self contained: its own inline style, one
 * inline line that opens the print box, no outside files, no forms, no frames.
 */
export const PRINT_PAGE_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

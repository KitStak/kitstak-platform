/**
 * Cross-origin access to the Portal search for the KitStak apps themselves. The app switcher in CRM,
 * WMS, Projects, Pulse, Crew and Ledger asks `POST /api/search` with the shared session cookie, so
 * those origins (and only those) may read the answer. Any other site gets no CORS headers: the
 * browser stops its JSON request at the preflight, as before.
 */
import { appUrls } from './app-urls';

/** How long a browser may reuse a preflight answer. */
const PREFLIGHT_MAX_AGE_SECONDS = 600;

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The origins of the KitStak apps, from the same addresses the search links to. */
export function appOrigins(urls: Readonly<Record<string, string>> = appUrls()): ReadonlySet<string> {
  return new Set(
    Object.values(urls)
      .map(originOf)
      .filter((origin): origin is string => origin !== null),
  );
}

/** CORS headers for a request from a KitStak app, or none for any other origin. */
export function searchCorsHeaders(
  origin: string | null,
  allowed: ReadonlySet<string> = appOrigins(),
): Record<string, string> {
  const vary = { Vary: 'Origin' };
  if (origin === null || !allowed.has(origin)) return vary;
  return {
    ...vary,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
  };
}

/** The answer to a preflight (`OPTIONS`) from a KitStak app. */
export function searchPreflight(
  origin: string | null,
  allowed: ReadonlySet<string> = appOrigins(),
): Response {
  const cors = searchCorsHeaders(origin, allowed);
  if (!('Access-Control-Allow-Origin' in cors)) return new Response(null, { status: 204, headers: cors });
  return new Response(null, {
    status: 204,
    headers: {
      ...cors,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': String(PREFLIGHT_MAX_AGE_SECONDS),
    },
  });
}

/** The same response with the CORS headers for its request added. */
export function withSearchCors(request: Request, response: Response): Response {
  for (const [name, value] of Object.entries(searchCorsHeaders(request.headers.get('origin')))) {
    response.headers.set(name, value);
  }
  return response;
}

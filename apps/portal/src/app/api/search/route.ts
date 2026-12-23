/**
 * The home page search. POST `{ q }`, answer `{ ok, results }`.
 *
 * The typed text travels in the body, not the address, so a customer's name never lands in an
 * access log. Who is asking and for which organization come from the session only: nothing in the
 * body can point the search at another organization. Every app applies its own access rules
 * (src/server/search/sources), and only apps on the organization's plan are read at all.
 *
 * It only reads, and the answer is JSON a page on another site cannot read, so there is no CSRF
 * token here. The KitStak apps themselves may read it (their app switcher searches from here), and
 * only they: see `@/server/search/cors`. Nothing is cached.
 */
import { runRequest } from '@kitstak/db/request-pool';
import { portalAllows } from '@/server/portal-permissions';
import { canSearch, searchModules } from '@/lib/org-permissions';
import { enforceRateLimit } from '@kitstak/billing/server';
import { recordQuery } from '@/lib/search/query';
import type { SearchResponse } from '@/lib/search/types';
import { getBillingContext } from '@/server/billing/context';
import { portalError } from '@/server/api-error';
import { db } from '@/server/db';
import { getOrgPlan } from '@/server/entitlements';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { appUrls } from '@/server/search/app-urls';
import { searchPreflight, withSearchCors } from '@/server/search/cors';
import { loadCompletion } from '@/server/search/completions';
import { errorTag } from '@/server/search/context';
import { getSearchDb, timeLimited } from '@/server/search/db';
import { loadPickStats, loadShortcuts } from '@/server/search/picks';
import { runSearch } from '@/server/search/run';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
/** Typing fires a search about every 250 ms at most. This leaves room for that and stops a script. */
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX = 600;
/** nginx's code for "the browser hung up": nobody reads this answer. */
const CLIENT_CLOSED = 499;
/** A search body is one short string. Anything bigger is not a search. */
const MAX_BODY_BYTES = 2_000;

function answer(body: SearchResponse, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Only the box's own JSON request is read. A plain form posted from another site is not. */
function isJsonRequest(request: Request): boolean {
  return (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
}

async function readQuery(request: Request): Promise<string | null> {
  if (!isJsonRequest(request)) return null;
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    const body: unknown = JSON.parse(raw);
    if (typeof body !== 'object' || body === null) return null;
    return recordQuery((body as { q?: unknown }).q);
  } catch {
    return null;
  }
}

/** The preflight a KitStak app's switcher sends before its JSON request. */
export function OPTIONS(request: Request): Response {
  return searchPreflight(request.headers.get('origin'));
}

export async function POST(request: Request): Promise<Response> {
  return runRequest(POSTScoped)(request);
}
async function POSTScoped(request: Request): Promise<Response> {
  return withSearchCors(request, await search(request));
}

async function search(request: Request): Promise<Response> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer({ ok: false, results: [], error: portalError(401, 'Sign in to search.') }, 401);

  const query = await readQuery(request);
  // Too short or not text: an empty answer, not an error. The box simply shows nothing yet.
  if (query === null) return answer({ ok: true, results: [] }, 200);

  // The next keystroke aborts this request in the browser. Stop before each costly step when it has.
  const gone = (): boolean => request.signal.aborted;

  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:search:${session.user.id}`,
      windowSeconds: RATE_WINDOW_SECONDS,
      max: RATE_MAX,
    });
    if (!allowed)
      return answer(
        {
          ok: false,
          results: [],
          error: portalError(429, 'Too many searches. Wait a minute and try again.'),
        },
        429,
      );

    if (gone()) return answer({ ok: true, results: [] }, CLIENT_CLOSED);

    const activeOrg = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
    // No organization, or a person who only manages billing: there are no apps to search.
    if (!activeOrg || !canSearch(activeOrg.roleString)) return answer({ ok: true, results: [] }, 200);

    const plan = await getOrgPlan(activeOrg.id);
    if (!plan.controls.search) return answer({ ok: true, results: [] }, 200);
    const [billing, picks, shortcuts, completion] = await Promise.all([
      getBillingContext(),
      // What the person opens is a nicety: without it the search still ranks by the text.
      loadPickStats(db, activeOrg.id, session.user.id).catch((error: unknown) => {
        console.error(`[portal] could not read search picks: ${errorTag(error)}`);
        return [];
      }),
      loadShortcuts(db, activeOrg.id, session.user.id, query).catch((error: unknown) => {
        console.error(`[portal] could not read search shortcuts: ${errorTag(error)}`);
        return new Set<string>();
      }),
      loadCompletion(db, activeOrg.id, session.user.id, query).catch((error: unknown) => {
        console.error(`[portal] could not read search completions: ${errorTag(error)}`);
        return null;
      }),
    ]);
    const isAdmin = await portalAllows(activeOrg, session.user.id, 'core.invitations.create');
    const portalGates = new Set<string>([
      ...(billing?.access.canView ? ['billing'] : []),
      ...(isAdmin ? ['invite'] : []),
    ]);

    if (gone()) return answer({ ok: true, results: [] }, CLIENT_CLOSED);

    const searchDb = getSearchDb();
    const { results, failed } = await runSearch({
      ctx: {
        db: searchDb,
        orgId: activeOrg.id,
        orgSlug: activeOrg.slug,
        userId: session.user.id,
        orgRoleRaw: activeOrg.roleString,
        query,
        appUrl: appUrls(),
      },
      entitled: searchModules(activeOrg.roleString, plan.modules),
      portalGates,
      picks,
      shortcuts,
      wrap: (source) => timeLimited(searchDb, source),
      // The typed text is left out of the log on purpose: it is often a customer's name.
      onSourceError: (app, error) => console.error(`[portal] search failed for ${app}: ${errorTag(error)}`),
    });
    return answer(
      {
        ok: true,
        results,
        ...(failed.length > 0 ? { failed } : {}),
        ...(completion !== null ? { completion } : {}),
      },
      200,
    );
  } catch (error: unknown) {
    console.error(`[portal] search failed: ${errorTag(error)}`);
    return answer(
      {
        ok: false,
        results: [],
        error: portalError(500, 'Search is not working right now. Try again in a moment.'),
      },
      500,
    );
  }
}

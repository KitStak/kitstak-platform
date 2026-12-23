/**
 * What the person opened lately from the home page search: GET, answer `{ ok, results }`.
 *
 * The empty box lists these as "Recent" (`results`, newest first) and "Suggested" (`suggested`: rows
 * opened more than once that are not in Recent, strongest habit first). Both come from this person's
 * own rows in `core.search_pick` (migration 0018), for the active organization, and only for apps
 * the organization still has. A row is a link to a record the person once opened: the app checks their access again
 * when it is opened. Nothing is cached.
 */
import { runRequest } from '@kitstak/db/request-pool';
import { visiblePicks } from '@/server/search/remembered';
import { canSearch } from '@/lib/org-permissions';
import { enforceRateLimit } from '@kitstak/billing/server';
import { homeLists } from '@/lib/search/affinity';
import type { HomeListsResponse } from '@/lib/search/types';
import { portalError } from '@/server/api-error';
import { db } from '@/server/db';
import { getOrgPlan } from '@/server/entitlements';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { errorTag } from '@/server/search/context';
import { rememberedRows } from '@/server/search/picks';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX = 60;
/** Rows listed in the empty box. */
const RECENT_LIMIT = 4;
const SUGGESTED_LIMIT = 3;
/** Remembered rows read to find the habits: a person's last 200 different links. */
const ROWS_READ = 200;

function answer(body: HomeListsResponse, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function GET(request: Request): Promise<Response> {
  return runRequest(GETScoped)(request);
}
async function GETScoped(request: Request): Promise<Response> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer({ ok: false, results: [], error: portalError(401, 'Sign in to search.') }, 401);

  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:search-recent:${session.user.id}`,
      windowSeconds: RATE_WINDOW_SECONDS,
      max: RATE_MAX,
    });
    if (!allowed)
      return answer({ ok: false, results: [], error: portalError(429, 'Too many requests.') }, 429);

    const activeOrg = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
    if (!activeOrg || !canSearch(activeOrg.roleString)) return answer({ ok: true, results: [] }, 200);

    const plan = await getOrgPlan(activeOrg.id);
    if (!plan.controls.search) return answer({ ok: true, results: [] }, 200);
    const entitled = plan.modules
      .filter((state) => state.entitled && canSearch(activeOrg.roleString, state.module))
      .map((state) => state.module);
    const rows = await visiblePicks(
      activeOrg,
      session.user.id,
      await rememberedRows(db, {
        orgId: activeOrg.id,
        userId: session.user.id,
        entitled,
        limit: ROWS_READ,
      }),
    );
    const lists = homeLists(rows, new Date(), { recent: RECENT_LIMIT, suggested: SUGGESTED_LIMIT });
    return answer({ ok: true, results: lists.recent, suggested: lists.suggested }, 200);
  } catch (error: unknown) {
    console.error(`[portal] could not read recent searches: ${errorTag(error)}`);
    return answer(
      { ok: false, results: [], error: portalError(500, 'Recent items are not available right now.') },
      500,
    );
  }
}

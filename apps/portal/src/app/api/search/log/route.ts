/**
 * How a home page search ended. POST `{ q, count, picked }`, answer `{ ok }`.
 *
 * One row per finished search goes to `core.search_log` (packages/db/drizzle/0016): the typed text,
 * how many records came back, and the row that was opened. The misses (count 0) and the picks are
 * what the search is tuned from. The opened row's link also goes to `core.search_pick` (0018), which
 * ranks that person's usual records first and lists their "Recent". Who and which organization come from the session only.
 *
 * The box never waits for this and never shows its answer, so a failure is logged and nothing more.
 */
import { auditForbidden } from '@kitstak/db/forbidden';
import { runRequest } from '@kitstak/db/request-pool';
import { sql } from 'drizzle-orm';
import { enforceRateLimit } from '@kitstak/billing/server';
import { getOrgPlan } from '@/server/entitlements';
import { canSearch } from '@/lib/org-permissions';
import { parseSearchReport } from '@/lib/search/report';
import { portalErrorResponse, type PortalErrorStatus } from '@/server/api-error';
import { db } from '@/server/db';
import { appUrls } from '@/server/search/app-urls';
import { errorTag } from '@/server/search/context';
import { isKnownHref, recordPick } from '@/server/search/picks';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const RATE_WINDOW_SECONDS = 60;
/** A person finishes a few searches a minute at most. */
const RATE_MAX = 60;
const MAX_BODY_BYTES = 2_000;

function answer(ok: true, status: 200): Response;
function answer(ok: false, status: PortalErrorStatus): Response;
function answer(ok: boolean, status: number): Response {
  if (!ok) return portalErrorResponse(status as PortalErrorStatus);
  return Response.json({ ok }, { status, headers: NO_STORE });
}

/** Only the box's own JSON request is read. A plain form posted from another site is not. */
function isJsonRequest(request: Request): boolean {
  return (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
}

async function readBody(request: Request): Promise<unknown> {
  if (!isJsonRequest(request)) return null;
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  return runRequest(POSTScoped)(request);
}
async function POSTScoped(request: Request): Promise<Response> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer(false, 401);

  const report = parseSearchReport(await readBody(request));
  if (report === null) return answer(false, 400);

  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:search-log:${session.user.id}`,
      windowSeconds: RATE_WINDOW_SECONDS,
      max: RATE_MAX,
    });
    if (!allowed) return answer(false, 429);

    const activeOrg = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
    if (!activeOrg || !canSearch(activeOrg.roleString) || !(await getOrgPlan(activeOrg.id)).controls.search) {
      if (activeOrg) await auditForbidden('portal', session.user.id, activeOrg.id, (work) => work(db));
      return answer(false, 403);
    }

    if (report.query !== null) {
      await db.execute(sql`
        insert into core.search_log (org_id, user_id, query, result_count, picked_app, picked_kind, picked_position)
        values (${activeOrg.id}::uuid, ${session.user.id}::uuid, ${report.query}, ${report.resultCount},
                ${report.picked?.app ?? null}, ${report.picked?.kind ?? null}, ${report.picked?.position ?? null})`);
    }

    // The row's own link is remembered only when it points into the Portal or one of the apps.
    const link = report.picked?.link ?? null;
    if (report.picked && link && isKnownHref(link.href, appUrls())) {
      await recordPick(db, {
        orgId: activeOrg.id,
        userId: session.user.id,
        app: report.picked.app,
        kind: report.picked.kind,
        link,
        query: report.query,
      });
    }
    return answer(true, 200);
  } catch (error: unknown) {
    // Not the error itself: its message carries the typed text.
    console.error(`[portal] could not write the search log: ${errorTag(error)}`);
    return answer(false, 500);
  }
}

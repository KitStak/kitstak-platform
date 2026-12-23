/**
 * "Clear search history": POST, answer `{ ok }`. Deletes everything the home page search remembers
 * about the person in the session, in every organization they belong to: the rows they opened
 * (`core.search_pick`), their search log lines and their questions. Nothing about a teammate.
 */
import { enforceRateLimit } from '@kitstak/billing/server';
import { portalErrorResponse, type PortalErrorStatus } from '@/server/api-error';
import { db } from '@/server/db';
import { errorTag } from '@/server/search/context';
import { clearHistory } from '@/server/search/picks';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function answer(ok: true, status: 200): Response;
function answer(ok: false, status: PortalErrorStatus): Response;
function answer(ok: boolean, status: number): Response {
  if (!ok) return portalErrorResponse(status as PortalErrorStatus);
  return Response.json({ ok }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  // Only the box's own JSON request clears anything. A plain form posted from another site does not.
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json'))
    return answer(false, 400);
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer(false, 401);

  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:search-history:${session.user.id}`,
      windowSeconds: 60,
      max: 10,
    });
    if (!allowed) return answer(false, 429);
    await clearHistory(db, session.user.id);
    return answer(true, 200);
  } catch (error: unknown) {
    console.error(`[portal] could not clear search history: ${errorTag(error)}`);
    return answer(false, 500);
  }
}

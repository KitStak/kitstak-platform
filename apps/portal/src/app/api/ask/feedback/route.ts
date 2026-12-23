/**
 * Thumbs up or down on an answer. POST `{ id, helpful }`, answer `{ ok }`.
 *
 * `id` is the row of `core.ask_log` the answer came with. Only the person who asked can mark it:
 * the update names their own user id from the session. Nothing waits for this.
 */
import { sql } from 'drizzle-orm';
import { enforceRateLimit } from '@kitstak/billing/server';
import { parseFeedbackRequest } from '@/lib/ask/request';
import { portalErrorResponse, type PortalErrorStatus } from '@/server/api-error';
import { db } from '@/server/db';
import { errorTag } from '@/server/search/context';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX = 60;
const MAX_BODY_BYTES = 500;

function answer(ok: true, status: 200): Response;
function answer(ok: false, status: PortalErrorStatus): Response;
function answer(ok: boolean, status: number): Response {
  if (!ok) return portalErrorResponse(status as PortalErrorStatus);
  return Response.json({ ok }, { status, headers: NO_STORE });
}

async function readBody(request: Request): Promise<unknown> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return null;
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer(false, 401);

  const feedback = parseFeedbackRequest(await readBody(request));
  if (feedback === null) return answer(false, 400);

  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:ask-feedback:${session.user.id}`,
      windowSeconds: RATE_WINDOW_SECONDS,
      max: RATE_MAX,
    });
    if (!allowed) return answer(false, 429);
    await db.execute(sql`
      update core.ask_log set helpful = ${feedback.helpful}
       where id = ${feedback.id}::uuid and user_id = ${session.user.id}::uuid`);
    return answer(true, 200);
  } catch (error: unknown) {
    console.error(`[portal] could not save answer feedback: ${errorTag(error)}`);
    return answer(false, 500);
  }
}

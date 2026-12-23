/**
 * The home page question box. POST `{ q, clientId?, from?, to?, today? }`, answer `AskResponse`
 * (src/lib/ask/types.ts).
 *
 * A question is answered by fixed rules on this server (src/server/ask): nothing is sent to a model
 * or to any outside service. Who is asking and for which organization come from the session only,
 * and the app the number comes from applies its own access rules. The typed text travels in the
 * body, never the address. Every question is written to `core.ask_log` with how it ended, so the
 * ones the box could not answer say what to teach it next.
 */
import { auditForbidden } from '@kitstak/db/forbidden';
import { runRequest } from '@kitstak/db/request-pool';
import { sql } from 'drizzle-orm';
import { enforceRateLimit } from '@kitstak/billing/server';
import { canSearch } from '@/lib/org-permissions';
import type { AskIntent } from '@/lib/ask/parse';
import { parseAskRequest } from '@/lib/ask/request';
import type { AskResponse, AskStatus } from '@/lib/ask/types';
import { answerQuestion } from '@/server/ask/answer';
import { portalError } from '@/server/api-error';
import { db } from '@/server/db';
import { getOrgPlan } from '@/server/entitlements';
import { env } from '@/server/env';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { errorTag } from '@/server/search/context';
import { getSearchDb, limitedRead } from '@/server/search/db';
import { getSessionFromHeaders } from '@/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
/** A person asks a question, reads the answer, changes the period. A script asks far more. */
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX = 60;
const MAX_BODY_BYTES = 2_000;
const FAILED = 'That question could not be answered right now. Try again in a moment.';

function answer(body: AskResponse, status: number): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Only the box's own JSON request is read. A plain form posted from another site is not. */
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

interface LogLine {
  readonly orgId: string;
  readonly userId: string;
  readonly question: string;
  readonly intent: AskIntent | null;
  readonly status: AskStatus | 'error';
}

/** Writes the question to the log and gives the row's id, for the thumbs. A lost line never costs the answer. */
async function writeLog(line: LogLine): Promise<string | null> {
  try {
    const written = await db.execute<{ id: string } & Record<string, unknown>>(sql`
      insert into core.ask_log (org_id, user_id, question, intent, status)
      values (${line.orgId}::uuid, ${line.userId}::uuid, ${line.question}, ${line.intent}, ${line.status})
      returning id::text as id`);
    return written.rows[0]?.id ?? null;
  } catch (error: unknown) {
    // Not the error itself: its message carries the typed text.
    console.error(`[portal] could not write the question log: ${errorTag(error)}`);
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  return runRequest(POSTScoped)(request);
}
async function POSTScoped(request: Request): Promise<Response> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) return answer({ ok: false, error: portalError(401, 'Sign in to ask a question.') }, 401);

  const asked = parseAskRequest(await readBody(request));
  if (asked === null)
    return answer({ ok: false, error: portalError(400, 'That is not a question the box can read.') }, 400);

  let log: Omit<LogLine, 'intent' | 'status'> | null = null;
  try {
    const allowed = await enforceRateLimit(db, {
      key: `portal:ask:${session.user.id}`,
      windowSeconds: RATE_WINDOW_SECONDS,
      max: RATE_MAX,
    });
    if (!allowed)
      return answer(
        { ok: false, error: portalError(429, 'Too many questions. Wait a minute and try again.') },
        429,
      );

    const activeOrg = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
    // Ask only serves Pulse and Ledger. Both exclude billing-only and warehouse-only members.
    if (
      !activeOrg ||
      (!canSearch(activeOrg.roleString, 'pulse') && !canSearch(activeOrg.roleString, 'ledger'))
    ) {
      if (activeOrg) await auditForbidden('portal', session.user.id, activeOrg.id, (work) => work(db));
      return answer({ ok: false, error: portalError(403, 'There is no organization to ask about.') }, 403);
    }
    log = { orgId: activeOrg.id, userId: session.user.id, question: asked.question };

    const plan = await getOrgPlan(activeOrg.id);
    // Each bridge still checks the reader's permissions before returning figures.
    const sources = plan.controls.ask;
    if (!sources.length) {
      if (activeOrg) await auditForbidden('portal', session.user.id, activeOrg.id, (work) => work(db));
      return answer(
        { ok: false, error: portalError(403, 'Questions are unavailable for this organization.') },
        403,
      );
    }
    const hasPulse = canSearch(activeOrg.roleString, 'pulse') && sources.includes('pulse');
    const hasLedger = canSearch(activeOrg.roleString, 'ledger') && sources.includes('ledger');
    const { outcome, intent } = await limitedRead(getSearchDb(), (tx) =>
      answerQuestion({
        db: tx,
        orgId: activeOrg.id,
        userId: session.user.id,
        request: asked,
        hasPulse,
        hasLedger,
        pulseUrl: env.NEXT_PUBLIC_PULSE_URL.replace(/\/+$/, ''),
        ledgerUrl: env.NEXT_PUBLIC_LEDGER_URL.replace(/\/+$/, ''),
      }),
    );
    const logId = await writeLog({ ...log, intent, status: outcome.status });
    return answer({ ...outcome, logId }, 200);
  } catch (error: unknown) {
    console.error(`[portal] question failed: ${errorTag(error)}`);
    if (log !== null) await writeLog({ ...log, intent: null, status: 'error' });
    return answer({ ok: false, error: portalError(500, FAILED) }, 500);
  }
}

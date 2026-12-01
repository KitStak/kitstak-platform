/**
 * The agent endpoint (docs/integration/AGENT_WRITE_API.md section 3): runs one allowlisted action as
 * the owner of a platform API token. Token only: it never reads a cookie, so there is nothing for
 * another site to ride on.
 *
 * Order: IP limit → token → per token limit → scope → owner's state → membership → plan → action →
 * input → what a token may not do → run. From the moment the token is known, every write outcome is
 * one `core.api_token_events` row; a real write and its row are one transaction.
 */
import 'server-only';
import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { isPlatformBearer, recordTokenWrite, TokenRateLimiter, wantsDryRun, type TokenWriteEvent } from '@kitstak/db/api-token-write';
import { ApiTokenError, resolveApiToken, scopeAllows, scopeRefusal, type ApiTokenLevel, type ResolvedApiToken } from '@kitstak/db/api-tokens';
import { isPasswordChangeRequired } from '@kitstak/db/password-change';
import { toActionError } from '@/server/actions/_action';
import { db, getDb } from '@/server/db';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import type { DomainContext } from '@/server/domain/_shared';
import { DomainError, invalid, isDomainError, notFound } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { tokenContext, type ProjectsContext } from '@/server/session';
import { toDomainContext } from '@/server/domain/_shared';
import { AGENT_ACTIONS, findAction, type AgentAction } from './actions';
import { unknownFields } from './unknown-fields';

const MAX_BODY_BYTES = 1024 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const limiter = new TokenRateLimiter();

/** Writes one token may have running at once here. Each holds a database connection until it is done. */
const MAX_RUNNING = 2;
const running = new Map<string, number>();

async function oneOfFew<T>(tokenId: string, work: () => Promise<T>): Promise<T> {
  const now = running.get(tokenId) ?? 0;
  if (now >= MAX_RUNNING) throw new RateLimited(1);
  running.set(tokenId, now + 1);
  try {
    return await work();
  } finally {
    const left = (running.get(tokenId) ?? 1) - 1;
    if (left > 0) running.set(tokenId, left);
    else running.delete(tokenId);
  }
}

class RateLimited extends DomainError {
  constructor(readonly seconds: number) {
    super('RATE_LIMITED', 'Too many requests. Slow down and try again shortly.');
  }
}

function take(kind: Parameters<TokenRateLimiter['take']>[0], subject: string, cost = 1): void {
  const seconds = limiter.take(kind, subject, cost);
  if (seconds > 0) throw new RateLimited(seconds);
}

/** The address the nearest proxy saw. Entries to the left of it are the caller's own words. */
function clientIp(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',').at(-1)?.trim().slice(0, 64) || 'unknown';
}

async function authenticate(request: Request): Promise<ResolvedApiToken> {
  if (!isPlatformBearer(request.headers)) throw new DomainError('UNAUTHENTICATED', 'Use an API token for this endpoint.');
  take('lookup', clientIp(request.headers));
  try {
    return await resolveApiToken(db, request.headers.get('authorization'));
  } catch (error: unknown) {
    if (error instanceof ApiTokenError) throw new DomainError('UNAUTHENTICATED', error.message);
    throw error;
  }
}

/** Scope, the owner's account, their membership and the plan. The action's own permission checks come after. */
async function authorize(token: ResolvedApiToken, level: ApiTokenLevel): Promise<ProjectsContext> {
  if (!scopeAllows(token.scopes, 'projects', level)) throw new DomainError('FORBIDDEN', scopeRefusal('projects', level));
  if (await isPasswordChangeRequired(db, token.userId)) {
    throw new DomainError('FORBIDDEN', 'The owner of this token must choose a new password first.');
  }
  const context = await tokenContext(token.userId, token.orgId);
  if (!context) throw new DomainError('UNAUTHENTICATED', 'This API token is not valid, was revoked or has expired.');
  await assertPlanAllows(context.org.id, { write: level === 'write' });
  return context;
}

async function readInput(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) throw invalid('The request is too large.');
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw invalid('The request is too large.');
  if (text === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalid('The request body must be valid JSON.');
  }
}

function parseInput(action: AgentAction, input: unknown): unknown {
  const data: unknown = action.schema.parse(input);
  // A misspelled field would be dropped without a word, and the write would look complete.
  const unknown = unknownFields(input, data);
  if (unknown.length > 0) {
    throw invalid('Some fields are not known here.', Object.fromEntries(unknown.slice(0, 20).map((path) => [path, 'This field is not known.'])));
  }
  const refusal = action.refuse(data);
  if (refusal) throw new DomainError('FORBIDDEN', refusal);
  return data;
}

function failure(error: unknown, described = toActionError(error)): NextResponse {
  const { code, message, fields } = described;
  const status = isDomainError(error) ? error.status : code === 'VALIDATION' ? 422 : 500;
  const retry: Record<string, string> = error instanceof RateLimited ? { 'Retry-After': String(error.seconds) } : {};
  return NextResponse.json({ error: { code, message, ...(fields && { fields }) } }, { status, headers: { ...NO_STORE, ...retry } });
}

interface WriteLog {
  readonly token: ResolvedApiToken;
  readonly action: string;
  readonly dryRun: boolean;
  readonly params: Readonly<Record<string, unknown>>;
}

const eventOf = (log: WriteLog, outcome: { readonly data?: unknown; readonly errorCode?: string }): TokenWriteEvent => ({
  tokenId: log.token.tokenId,
  orgId: log.token.orgId,
  app: 'projects',
  action: log.action,
  params: log.params,
  dryRun: log.dryRun,
  ...outcome,
});

/** Logs a refusal or a dry run, which changed nothing. Best effort: it never fails the answer. */
async function logOutcome(log: WriteLog, outcome: { readonly data?: unknown; readonly errorCode?: string }): Promise<void> {
  try {
    await recordTokenWrite(db, eventOf(log, outcome));
  } catch (error: unknown) {
    console.error('[projects] token event failed', { tokenId: log.token.tokenId, error });
  }
}

/** The screens read through the same cache a server action refreshes. The write is saved whatever happens here. */
function refreshScreens(): void {
  try {
    revalidatePath('/', 'layout');
  } catch (error: unknown) {
    console.error('[projects] revalidate after a token write failed', error);
  }
}

async function runWrite(action: AgentAction, data: unknown, ctx: DomainContext, log: WriteLog): Promise<unknown> {
  const output = await runUnitOfWork(getDb(), () => action.run(data, ctx), {
    dryRun: log.dryRun,
    beforeCommit: (tx, result) => recordTokenWrite(tx, eventOf(log, { data: result })),
  });
  if (log.dryRun) await logOutcome(log, { data: output });
  else refreshScreens();
  return output;
}

/** POST /api/v1/agent/{action} */
export async function runAgentAction(request: Request, name: string): Promise<NextResponse> {
  let log: WriteLog | null = null;
  try {
    const token = await authenticate(request);
    const action = findAction(name);
    const level = action?.level ?? 'write';
    const dryRun = wantsDryRun(request.headers);
    if (level === 'write') {
      // Every write request counts, refused ones too, so a bad loop is not a flood of log rows.
      take('write', token.tokenId);
      // An unknown name is the caller's own text, so it is not what gets logged.
      log = { token, action: action ? name : 'unknown', dryRun, params: {} };
    } else {
      take('read', token.tokenId);
    }
    const context = await authorize(token, level);
    if (!action) throw notFound('That action');
    const data = parseInput(action, await readInput(request));
    const ctx = toDomainContext(context);
    if (!log) return NextResponse.json({ data: (await action.run(data, ctx)) ?? null }, { headers: NO_STORE });

    log = { ...log, params: { ...(data as Record<string, unknown>) } };
    const more = action.records(data) - 1;
    if (more > 0) take('write', token.tokenId, more);
    const write = log;
    const output = await oneOfFew(token.tokenId, () => runWrite(action, data, ctx, write));
    log = null;
    return NextResponse.json({ data: output ?? null, ...(dryRun && { meta: { dryRun: true } }) }, { headers: NO_STORE });
  } catch (error: unknown) {
    const described = toActionError(error);
    if (log && !(error instanceof RateLimited)) await logOutcome(log, { errorCode: described.code });
    return failure(error, described);
  }
}

/** GET /api/v1/agent: what the token is, and what it may run here. */
export async function describeAgent(request: Request): Promise<NextResponse> {
  try {
    const token = await authenticate(request);
    take('read', token.tokenId);
    const context = await authorize(token, 'read');
    const canWrite = scopeAllows(token.scopes, 'projects', 'write');
    const { id, slug, name } = context.org;
    return NextResponse.json(
      {
        data: {
          app: 'projects',
          name: token.name,
          expiresAt: token.expiresAt,
          scopes: token.scopes,
          org: { id, slug, name },
          user: { id: context.user.id, name: context.user.name },
          role: context.orgRole,
          actions: Object.entries(AGENT_ACTIONS).flatMap(([key, action]) => (action.level === 'read' || canWrite ? [key] : [])),
        },
      },
      { headers: NO_STORE },
    );
  } catch (error: unknown) {
    return failure(error);
  }
}

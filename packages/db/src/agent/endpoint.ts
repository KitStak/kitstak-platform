/**
 * The agent endpoint of an app (docs/integration/AGENT_WRITE_API.md section 3): runs one allowlisted
 * action as the owner of a platform API token. Token only: it never reads a cookie, so there is
 * nothing for another site to ride on. Each app brings its actions, its transaction and its errors
 * (`AgentApp`); the order of the checks and the log are the same everywhere.
 *
 * Order: IP limit → token → per token limit → scope → owner's state → membership → plan → action →
 * input → what a token may not do → run. A real write commits together with its token log.
 * Database budgets for refusals and dry runs span all instances.
 */
import { auditForbidden } from '../forbidden';
import {
  isPlatformBearer,
  recordTokenWrite,
  TokenRateLimiter,
  wantsDryRun,
  type TokenWriteEvent,
} from '../api-token-write';
import {
  ApiTokenError,
  resolveApiToken,
  scopeAllows,
  scopeRefusal,
  type ApiTokenApp,
  type ApiTokenLevel,
  type Executor,
  type ResolvedApiToken,
} from '../api-tokens';
import { isPasswordChangeRequired, type PasswordChangeDb } from '../password-change';
import { tokenPermissions, getPermission } from '@kitstak/permissions/registry';
import { unknownFields } from './unknown-fields';

export interface AgentAction<Ctx> {
  readonly level: ApiTokenLevel;
  readonly schema: { parse(input: unknown): unknown };
  readonly run: (data: unknown, ctx: Ctx) => Promise<unknown>;
  /** Records one call writes, for the per token limit. */
  readonly records: (data: unknown) => number;
  /** Why this input is not allowed with a token, or null. */
  readonly refuse: (data: unknown) => string | null;
  /** How long one statement may take. Default 30 seconds. */
  readonly timeoutSeconds?: number;
}

export interface AgentWriteOptions<D> {
  readonly records?: (data: D) => number;
  readonly refuse?: (data: D) => string | null;
  readonly timeoutSeconds?: number;
}

export function agentAction<Ctx, D>(
  level: ApiTokenLevel,
  permission: (ctx: Ctx, data: D) => Promise<void>,
  operation: {
    readonly schema: { parse(input: unknown): D };
    readonly run: (data: D, ctx: Ctx) => Promise<unknown>;
  },
  options: AgentWriteOptions<D> = {},
): AgentAction<Ctx> {
  // The endpoint parses with `schema` before it calls the others, so the casts are what it checked.
  return {
    level,
    schema: operation.schema,
    run: async (data, ctx) => {
      // The token scope limits the operation. Its owner's current permission
      // must still authorize this input, including on dry runs and bulk writes.
      await permission(ctx, data as D);
      return operation.run(data as D, ctx);
    },
    records: (data) => Math.max(1, options.records?.(data as D) ?? 1),
    refuse: (data) => options.refuse?.(data as D) ?? null,
    ...(options.timeoutSeconds !== undefined && { timeoutSeconds: options.timeoutSeconds }),
  };
}

/** Who a token acts as, in the app. */
export interface AgentCaller<Ctx> {
  readonly ctx: Ctx;
  readonly org: { readonly id: string; readonly slug: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
  readonly role: string;
}

export interface AgentFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export interface AgentWrite {
  readonly dryRun: boolean;
  readonly timeoutSeconds?: number;
  /** Call it in the write's own transaction, last. */
  readonly beforeCommit: (executor: Executor, output: unknown) => Promise<void>;
}

type OperationChecks = Readonly<Record<string, readonly string[]>>;

/** Neither the client nor the token supplies these checks. A registry change
 * cannot silently expand what the deployed handlers are permitted to do. */
export function matchesActionPolicy(
  app: ApiTokenApp,
  name: string,
  level: ApiTokenLevel,
  checks: OperationChecks,
): boolean {
  const allowed = tokenPermissions({ app, action: name, level });
  const required = Object.keys(checks).filter((id) => checks[id]!.includes(name));
  return (
    required.length > 0 &&
    required.length === allowed.length &&
    required.every((id) => {
      const def = getPermission(id);
      return (
        allowed.includes(id) && !!def && def.token !== 'never' && def.tokenActions.includes(app + '.' + name)
      );
    })
  );
}

export interface AgentApp<Ctx> {
  readonly checks: OperationChecks;
  readonly app: ApiTokenApp;
  readonly actions: Readonly<Record<string, AgentAction<Ctx>>>;
  /** Runs `work` with a handle that may use the core token tables. */
  readonly withCore: <T>(work: (db: Executor & PasswordChangeDb) => Promise<T>) => Promise<T>;
  /** The token's owner in the token's org, or null when they are not (or no longer) a member. */
  readonly caller: (userId: string, orgId: string) => Promise<AgentCaller<Ctx> | null>;
  /** Throws when the org's plan does not allow this. */
  readonly assertPlan: (orgId: string, kind: { readonly write: boolean }) => Promise<void>;
  readonly read: (caller: AgentCaller<Ctx>, work: () => Promise<unknown>) => Promise<unknown>;
  /** Runs `work` in one transaction that a dry run rolls back. */
  readonly write: (
    caller: AgentCaller<Ctx>,
    work: () => Promise<unknown>,
    options: AgentWrite,
  ) => Promise<unknown>;
  /** The app's own errors as an answer. Logs what it does not know. */
  readonly describeError: (error: unknown) => AgentFailure;
  /** After a real write: refresh what the screens keep. */
  readonly afterWrite: () => void;
}

const MAX_BODY_BYTES = 1024 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const NOT_VALID = 'This API token is not valid, was revoked or has expired.';

/**
 * Writes running at once in this process. Each holds a database connection until it is done, and may
 * need a second one for a read in another app, so all of them together stay well under the pool (5).
 * A slow write (`timeoutSeconds`) holds it for minutes, so there is one of those.
 */
const MAX_RUNNING = { token: 2, all: 3, slow: 1 } as const;

/** A refusal of the endpoint itself. */
class AgentRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = 'AgentRefusal';
  }
}

class RateLimited extends AgentRefusal {
  constructor(readonly seconds: number) {
    super(429, 'RATE_LIMITED', 'Too many requests. Slow down and try again shortly.');
  }
}

const unauthenticated = (message: string) => new AgentRefusal(401, 'UNAUTHENTICATED', message);
const forbidden = (message: string) => new AgentRefusal(403, 'FORBIDDEN', message);
const invalid = (message: string, fields?: Record<string, string>) =>
  new AgentRefusal(422, 'VALIDATION', message, fields);

/** The address the nearest proxy saw. Entries to the left of it are the caller's own words. */
function clientIp(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',').at(-1)?.trim().slice(0, 64) || 'unknown';
}

async function readInput(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_BYTES)
    throw invalid('The request is too large.');
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw invalid('The request is too large.');
  if (text === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalid('The request body must be valid JSON.');
  }
}

function parseInput(action: Pick<AgentAction<never>, 'schema' | 'refuse'>, input: unknown): unknown {
  const data = action.schema.parse(input);
  // A misspelled field would be dropped without a word, and the write would look complete.
  const unknown = unknownFields(input, data);
  if (unknown.length > 0) {
    throw invalid(
      'Some fields are not known here.',
      Object.fromEntries(unknown.slice(0, 20).map((path) => [path, 'This field is not known.'])),
    );
  }
  const refusal = action.refuse(data);
  if (refusal) throw forbidden(refusal);
  return data;
}

interface WriteLog {
  readonly token: ResolvedApiToken;
  readonly action: string;
  readonly dryRun: boolean;
  readonly params: Readonly<Record<string, unknown>>;
}

interface Outcome {
  readonly data?: unknown;
  readonly errorCode?: string;
}

export interface AgentEndpoint {
  /** POST /api/v1/agent/{action} */
  readonly run: (request: Request, action: string) => Promise<Response>;
  /** GET /api/v1/agent: what the token is, and what it may run here. */
  readonly describe: (request: Request) => Promise<Response>;
}

/** Own keys only, so `constructor` and friends are not actions. */
export function findAgentAction<Ctx>(
  actions: Readonly<Record<string, AgentAction<Ctx>>>,
  name: string,
): AgentAction<Ctx> | null {
  return Object.hasOwn(actions, name) ? (actions[name] ?? null) : null;
}

export function createAgentEndpoint<Ctx>(app: AgentApp<Ctx>): AgentEndpoint {
  const limiter = new TokenRateLimiter();
  const running = new Map<string, number>();

  async function oneOfFew<T>(tokenId: string, slow: boolean, work: () => Promise<T>): Promise<T> {
    const limits: [string, number][] = [
      [`token:${tokenId}`, MAX_RUNNING.token],
      ['all', MAX_RUNNING.all],
      ...(slow ? [['slow', MAX_RUNNING.slow] as [string, number]] : []),
    ];
    if (limits.some(([key, most]) => (running.get(key) ?? 0) >= most)) throw new RateLimited(slow ? 10 : 1);
    for (const [key] of limits) running.set(key, (running.get(key) ?? 0) + 1);
    try {
      return await work();
    } finally {
      for (const [key] of limits) {
        const left = (running.get(key) ?? 1) - 1;
        if (left > 0) running.set(key, left);
        else running.delete(key);
      }
    }
  }

  function take(kind: Parameters<TokenRateLimiter['take']>[0], subject: string, cost = 1): void {
    const seconds = limiter.take(kind, subject, cost);
    if (seconds > 0) throw new RateLimited(seconds);
  }

  async function authenticate(request: Request): Promise<ResolvedApiToken> {
    if (!isPlatformBearer(request.headers)) throw unauthenticated('Use an API token for this endpoint.');
    take('lookup', clientIp(request.headers));
    try {
      return await app.withCore((db) => resolveApiToken(db, request.headers.get('authorization')));
    } catch (error: unknown) {
      if (error instanceof ApiTokenError) throw unauthenticated(error.message);
      throw error;
    }
  }

  /** Scope, the owner's account, their membership and the plan. The action's own permission checks come after. */
  async function authorize(token: ResolvedApiToken, level: ApiTokenLevel): Promise<AgentCaller<Ctx>> {
    if (!scopeAllows(token.scopes, app.app, level)) throw forbidden(scopeRefusal(app.app, level));
    if (await app.withCore((db) => isPasswordChangeRequired(db, token.userId))) {
      throw forbidden('The owner of this token must choose a new password first.');
    }
    const caller = await app.caller(token.userId, token.orgId);
    if (!caller) throw unauthenticated(NOT_VALID);
    await app.assertPlan(caller.org.id, { write: level === 'write' });
    return caller;
  }

  const describeError = (error: unknown): AgentFailure =>
    error instanceof AgentRefusal
      ? { status: error.status, code: error.code, message: error.message, fields: error.fields }
      : app.describeError(error);

  function failure(error: unknown, described: AgentFailure): Response {
    const { status, code, message, fields } = described;
    const retry: Record<string, string> =
      error instanceof RateLimited ? { 'Retry-After': String(error.seconds) } : {};
    return Response.json(
      { error: { code, message, ...(fields && { fields }) } },
      { status, headers: { ...NO_STORE, ...retry } },
    );
  }

  const eventOf = (log: WriteLog, outcome: Outcome): TokenWriteEvent => ({
    tokenId: log.token.tokenId,
    orgId: log.token.orgId,
    app: app.app,
    action: log.action,
    params: log.params,
    dryRun: log.dryRun,
    ...outcome,
  });

  /** Logs a refusal or a dry run, which changed nothing. Best effort: it never fails the answer. */
  async function logOutcome(log: WriteLog, outcome: Outcome): Promise<void> {
    try {
      await app.withCore((db) => recordTokenWrite(db, eventOf(log, outcome)));
    } catch (error: unknown) {
      console.error(`[${app.app}] token event failed`, { tokenId: log.token.tokenId, error });
    }
  }

  /** The write is saved whatever happens here. */
  function refreshScreens(): void {
    try {
      app.afterWrite();
    } catch (error: unknown) {
      console.error(`[${app.app}] refresh after a token write failed`, error);
    }
  }

  async function runWrite(
    action: AgentAction<Ctx>,
    data: unknown,
    caller: AgentCaller<Ctx>,
    log: WriteLog,
  ): Promise<unknown> {
    const output = await app.write(caller, () => action.run(data, caller.ctx), {
      dryRun: log.dryRun,
      timeoutSeconds: action.timeoutSeconds,
      beforeCommit: (executor, result) => recordTokenWrite(executor, eventOf(log, { data: result })),
    });
    if (log.dryRun) await logOutcome(log, { data: output });
    else refreshScreens();
    return output;
  }

  async function run(request: Request, name: string): Promise<Response> {
    let log: WriteLog | null = null;
    let verified: ResolvedApiToken | null = null;
    try {
      const token = await authenticate(request);
      verified = token;
      const found = findAgentAction(app.actions, name);
      const action = found && matchesActionPolicy(app.app, name, found.level, app.checks) ? found : null;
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
      const caller = await authorize(token, level);
      if (!action)
        throw new AgentRefusal(
          404,
          'NOT_FOUND',
          "That action doesn't exist or you no longer have access to it.",
        );
      const data = parseInput(action, await readInput(request));
      if (!log) {
        const found = await app.read(caller, () => action.run(data, caller.ctx));
        return Response.json({ data: found ?? null }, { headers: NO_STORE });
      }
      log = { ...log, params: { ...(data as Record<string, unknown>) } };
      const more = action.records(data) - 1;
      if (more > 0) take('write', token.tokenId, more);
      const write = log;
      const output = await oneOfFew(token.tokenId, action.timeoutSeconds !== undefined, () =>
        runWrite(action, data, caller, write),
      );
      log = null;
      return Response.json(
        { data: output ?? null, ...(dryRun && { meta: { dryRun: true } }) },
        { headers: NO_STORE },
      );
    } catch (error: unknown) {
      const described = describeError(error);
      if (log && !(error instanceof RateLimited)) await logOutcome(log, { errorCode: described.code });
      // Write refusals already reach Core through the bounded token log.
      if (!log && verified && described.status === 403) {
        await auditForbidden(app.app, verified.userId, verified.orgId, app.withCore);
      }
      return failure(error, described);
    }
  }

  async function describe(request: Request): Promise<Response> {
    let verified: ResolvedApiToken | null = null;
    try {
      const token = await authenticate(request);
      verified = token;
      take('read', token.tokenId);
      const { org, user, role } = await authorize(token, 'read');
      const canWrite = scopeAllows(token.scopes, app.app, 'write');
      return Response.json(
        {
          data: {
            app: app.app,
            name: token.name,
            expiresAt: token.expiresAt,
            scopes: token.scopes,
            org: { id: org.id, slug: org.slug, name: org.name },
            user: { id: user.id, name: user.name },
            role,
            actions: Object.entries(app.actions).flatMap(([key, action]) =>
              matchesActionPolicy(app.app, key, action.level, app.checks) &&
              (action.level === 'read' || canWrite)
                ? [key]
                : [],
            ),
          },
        },
        { headers: NO_STORE },
      );
    } catch (error: unknown) {
      const described = describeError(error);
      if (verified && described.status === 403) {
        await auditForbidden(app.app, verified.userId, verified.orgId, app.withCore);
      }
      return failure(error, described);
    }
  }

  return { run, describe };
}

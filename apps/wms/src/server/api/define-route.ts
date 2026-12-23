import { auditForbidden } from '@kitstak/db/forbidden';
import { restrictedWarehouse } from '../db/restricted';
/**
 * `defineRoute()` — the one way to build an API handler (BUILD_PLAN 0.2).
 *
 *   export const GET = defineRoute({
 *     permission: "fulfillment.shipment_orders.view",
 *     query: z.object({ status: z.string().optional() }),
 *     handler: async ({ db, auth, query, grid }) => listResult(await listOrders(db, ...), meta),
 *   });
 *
 * Pipeline: session (Better Auth `core.session`) → plan gate → same-origin (non-GET) → permission →
 * rate limit (mutations) → zod params/query/body → handler → envelope. Mutations (and
 * `transaction: true`) run the handler inside `db.transaction(async (tx) => …)` after
 * `takeWriteLock(tx)`: one app-wide advisory lock, so writers are serialised exactly as with
 * SQLite and allocation / ledger / sequence logic needs no per-site locking. The handler gets
 * the transaction as `ctx.db` and MUST use only that handle (never the global db) for queries.
 * Domain errors map to `{ success:false, error, code, fieldErrors }`; a thrown error rolls the
 * transaction back. Stack traces never reach the client. Every request emits one log line.
 *
 * Not on `@kitstak/auth/route-runner` (T-13), because the runner's order cannot hold these without
 * changing an answer; `define-route.order.pinned.test.ts` pins the order here:
 * - the same-origin check comes after the session and the plan gate, because its refusal is
 *   audited in the org's own warehouse schema. The runner checks it before the session, so a
 *   signed out or unpaid cross-site write would answer 403 where it now answers 401 or 402;
 * - the permissions are read with the warehouse handle, which only the session can name;
 * - the rate limit comes after the permission and before the params, query and body are read;
 * - the handler runs in the app's write transaction, inside the tenant and time zone scope;
 * - a public route runs with no context, and every request, refused or not, writes one log line.
 */
import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { writeAudit, type AuditEntry } from '@/server/auth/audit';
import { buildAuthContext, type AuthContext } from '@/server/auth/context';
import { isSafeMethod, verifyOrigin } from '@/server/auth/origin';
import { allows } from '@/server/auth/permissions';
import { auditIp, clientIp, hitRateLimit, RATE_LIMITS, type RateLimitPolicy } from '@/server/auth/rate-limit';
import { requirePickerProvider, requireWmsEntitlement } from '@/server/auth/entitlements';
import { CONTEXT_CLIENT_COOKIE, CONTEXT_WAREHOUSE_COOKIE } from '@/server/auth/scope';
import { getRequestSession, readCookie } from '@/server/auth/session';
import { log } from '@/server/log';
import { parseGridQuery, type GridQuery } from '@/server/query/grid-query';
import { getPlatformDb, getTenantDbFor, type AppDb } from './db';
import { runWithTenant } from '@/server/tenancy/request';
import { withWriteTx } from '@/server/db/sql';
import { jsonError, jsonOk, isRouteResult } from './envelope';
import { AppError, forbiddenError, fromZodError, toAppError, unauthenticatedError } from './errors';
import { deepRedactFor } from '@/server/repositories/roles-redaction';
import { parseTzOffset, runWithTzOffset, TZ_OFFSET_HEADER } from '@/server/query/request-tz';

export const MAX_JSON_BODY_BYTES = 1_000_000;

type AuthMode = 'required' | 'public';
type Schema = z.ZodType | undefined;
type Out<S extends Schema, Fallback> = S extends z.ZodType ? z.output<S> : Fallback;

export interface RouteCtx<Q, B, P, A extends AuthMode> {
  readonly request: NextRequest;
  readonly requestId: string;
  readonly method: string;
  /** Database or, for mutations, the open transaction. */
  readonly db: AppDb;
  /** Background repairs on reads require a full plan. Public and exempt routes default to false. */
  readonly hasFullPlan: boolean;
  readonly auth: A extends 'public' ? AuthContext | null : AuthContext;
  readonly query: Q;
  readonly body: B;
  readonly params: P;
  readonly searchParams: URLSearchParams;
  /** Parses the grid grammar from the URL; throws VALIDATION on malformed parts. */
  grid(): GridQuery;
  /** Audit/display address: first `x-forwarded-for` hop — attacker-chosen, data only. */
  readonly ip: string;
  /**
   * Spoof-resistant rate-limit key (`clientIp`): honours `x-forwarded-for` only behind
   * a trusted proxy (TRUST_PROXY=1), otherwise the shared "direct" bucket. Routes that
   * hand-roll limits (forgot/reset) MUST key on this, never on `ip` (auth review H2).
   */
  readonly rateIp: string;
  readonly userAgent: string | null;
  /** For change_log / ledger calls: `{ userId, source: <email> }`. */
  readonly actor: { readonly userId: string | null; readonly source: string };
  /** Best-effort audit row (savepoint; never fails the request). Await it. */
  audit(entry: Omit<AuditEntry, 'userId' | 'ip' | 'userAgent'>): Promise<void>;
}

type PickerProvider = (query: Readonly<Record<string, string>>) => 'tasks' | 'accounts' | null;

export interface RouteConfig<QS extends Schema, BS extends Schema, PS extends Schema, A extends AuthMode, R> {
  /** Label for logs; defaults to the request path. */
  readonly name?: string;
  readonly auth?: A;
  /** Required permission (any-of when an array). */
  readonly permission: string | readonly string[];
  /** ADR-017 explicit sibling reads check provider access before resource permissions. */
  readonly pickerProvider?: PickerProvider;
  readonly query?: QS;
  readonly body?: BS;
  readonly params?: PS;
  /**
   * Same-origin check on non-GET (the CSRF token is retired — blueprint §1.4). Set
   * false only for endpoints that must accept cross-site posts (e.g. SAML ACS).
   */
  readonly csrf?: boolean;
  /** Default: `RATE_LIMITS.mutation` per user on non-GET. */
  readonly rateLimit?: RateLimitPolicy | false;
  /**
   * Default: true on non-GET. The handler then runs inside one Postgres transaction holding
   * the app write lock (`takeWriteLock`); `ctx.db` is that transaction.
   */
  readonly transaction?: boolean;
  readonly handler: (
    ctx: RouteCtx<Out<QS, Record<string, string>>, Out<BS, undefined>, Out<PS, Record<string, string>>, A>,
  ) => R | Promise<R>;
}

export interface RouteSegmentContext {
  readonly params: Promise<Record<string, string | string[] | undefined>>;
}

export type RouteHandler = (request: NextRequest, segment?: RouteSegmentContext) => Promise<Response>;

function parseWith<S extends z.ZodType>(schema: S, value: unknown, prefix: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw fromZodError(parsed.error, prefix);
  return parsed.data;
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_JSON_BODY_BYTES) throw new AppError('VALIDATION', 'Request body is too large');
  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) throw new AppError('VALIDATION', 'Request body is too large');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError('VALIDATION', 'Request body must be valid JSON');
  }
}

/**
 * JSON envelope for a handler result. Role data restrictions (Manage Restrictions: carrier
 * cost, carrier account data, rate shopping data) are applied to every authenticated JSON
 * payload here, at any depth; raw `Response` values (files, streams) pass through untouched.
 */
function toResponse(value: unknown, requestId: string, auth: AuthContext | null): Response {
  if (value instanceof Response) return value;
  const headers = { 'x-request-id': requestId };
  const redact = <T>(v: T): T => (auth && auth.restrictions.length > 0 ? deepRedactFor(auth, v) : v);
  if (isRouteResult(value)) {
    return jsonOk(redact(value.data), {
      status: value.status,
      meta: redact(value.meta),
      hiddenFields: auth?.restrictions,
      headers: { ...headers, ...(value.headers ?? {}) },
    });
  }
  return jsonOk(redact(value ?? null), { headers, hiddenFields: auth?.restrictions });
}

interface Guarded {
  readonly hasFullPlan: boolean;
  readonly auth: AuthContext | null;
  /** The request's warehouse handle (the platform handle for anonymous requests). */
  readonly db: AppDb;
  /** The request's warehouse schema, when signed in. */
  readonly tenantSchema: string | null;
}

async function guard(
  platformDb: AppDb,
  request: NextRequest,
  config: {
    auth?: AuthMode;
    permission: string | readonly string[];
    pickerProvider?: PickerProvider;
    csrf?: boolean;
    rateLimit?: RateLimitPolicy | false;
  },
  meta: {
    verified: (actorId: string, orgId: string) => void;
    ip: string;
    rateIp: string;
    userAgent: string | null;
    route: string;
  },
): Promise<Guarded> {
  const mutation = !isSafeMethod(request.method);
  const required = (config.auth ?? 'required') === 'required';
  const session = await getRequestSession(platformDb, request, required ? meta.verified : undefined);
  if (session.ok) meta.verified(session.user.id, session.user.orgId);
  if (required && !session.ok) {
    // Signed in, but no org of theirs has a warehouse: not a sign-in problem.
    if (session.reason === 'no_profile')
      throw forbiddenError('Ask a warehouse admin to add your WMS profile and assign a warehouse');
    if (session.reason === 'no_warehouse')
      throw forbiddenError('Your organization does not have a KitStak WMS warehouse yet');
    throw unauthenticatedError();
  }

  // One separate warehouse per organization: everything below runs on the session org's
  // schema (the platform handle for the platform org and for anonymous requests).
  const tenantSchema = session.ok ? session.user.tenantSchema : null;
  const db =
    tenantSchema && (tenantSchema !== 'wms' || restrictedWarehouse())
      ? await getTenantDbFor(tenantSchema)
      : platformDb;

  // Plan gate (docs/billing/CONTRACTS.md section 18): the request's org must have the `wms`
  // module in its plan. View only (trial over, payment late, paused, plan ended) lets reads
  // through and refuses every change with PLAN_READ_ONLY. `auth: 'public'` routes and the
  // exempt paths (health, cron tick, bootstrap) skip; dev/test default to allow-all (see
  // @/server/auth/entitlements).
  const hasFullPlan =
    required &&
    session.ok &&
    (await requireWmsEntitlement(
      restrictedWarehouse() ? db : platformDb,
      session.user.orgId,
      new URL(request.url).pathname,
      request.method,
    )) === 'full';

  if (required && session.ok && config.pickerProvider) {
    // Match the handler's last-value query parsing, including repeated parameters.
    const picker = config.pickerProvider(Object.fromEntries(new URL(request.url).searchParams));
    if (picker) await requirePickerProvider(db, session.user.orgId, picker);
  }

  const auth = session.ok
    ? await buildAuthContext(db, session.user, {
        warehouseId: readCookie(request, CONTEXT_WAREHOUSE_COOKIE) ?? null,
        clientId: readCookie(request, CONTEXT_CLIENT_COOKIE) ?? null,
      })
    : null;
  const audit = async (action: string, detail: Record<string, unknown>): Promise<void> =>
    await writeAudit(db, {
      action,
      entity: 'route',
      entityId: meta.route,
      userId: auth?.user.id ?? null,
      outcome: 'failure',
      detail,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

  if (mutation && config.csrf !== false) {
    const check = verifyOrigin(request);
    if (!check.ok) {
      await audit('security.csrf_rejected', { reason: check.reason, method: request.method });
      throw new AppError('CSRF', 'Cross-site requests are not allowed. Refresh the page and try again.');
    }
  }

  if (!config.permission || (config.permission === 'public') !== !required) throw forbiddenError();
  // Session-only routes resolve permissions from the selected resource (e.g. files)
  // or operate on the caller's own settings. They always require warehouse access.
  if (config.permission === 'session' && (!auth || auth.permissions.size === 0)) throw forbiddenError();
  if (config.permission !== 'session' && config.permission !== 'public') {
    const keys = typeof config.permission === 'string' ? [config.permission] : config.permission;
    // The central check (T-08): deny by default, through `authorize()` in @kitstak/permissions.
    if (!auth || !allows(auth, keys)) {
      await audit('security.permission_denied', { permission: keys, method: request.method });
      throw forbiddenError();
    }
  }

  const policy =
    config.rateLimit === undefined ? (mutation ? RATE_LIMITS.mutation : false) : config.rateLimit;
  if (policy) {
    const subject = auth?.user.id ?? `ip:${meta.rateIp}`;
    const limit = await hitRateLimit(db, policy, subject);
    if (!limit.allowed) {
      throw new AppError('RATE_LIMITED', 'Too many requests. Please slow down and try again shortly.', {
        headers: { 'Retry-After': String(limit.retryAfterSeconds) },
      });
    }
  }
  return { auth, db, tenantSchema, hasFullPlan };
}

export function defineRoute<
  QS extends Schema = undefined,
  BS extends Schema = undefined,
  PS extends Schema = undefined,
  A extends AuthMode = 'required',
  R = unknown,
>(config: RouteConfig<QS, BS, PS, A, R>): RouteHandler {
  return async (request, segment) => {
    const started = Date.now();
    const requestId = randomUUID();
    const route = config.name ?? new URL(request.url).pathname;
    // Audit / session rows get the real client address; the rate-limit bucket keeps clientIp.
    const ip = auditIp(request);
    const rateIp = clientIp(request);
    const userAgent = request.headers.get('user-agent');
    let userId: string | null = null;
    let status = 500;
    let denied: (() => Promise<void>) | undefined;
    let errorForLog: unknown;

    try {
      const platformDb = await getPlatformDb();
      const { auth, db, tenantSchema, hasFullPlan } = await guard(platformDb, request, config, {
        verified(actorId, orgId) {
          denied = () => auditForbidden('wms', actorId, orgId, (work) => work(platformDb));
        },
        ip,
        rateIp,
        userAgent,
        route,
      });
      userId = auth?.user.id ?? null;

      const rawParams = segment ? await segment.params : {};
      const params = config.params ? parseWith(config.params, rawParams, 'Invalid path') : rawParams;
      const searchParams = new URL(request.url).searchParams;
      const rawQuery = Object.fromEntries(searchParams.entries());
      const query = config.query ? parseWith(config.query, rawQuery, 'Invalid query') : rawQuery;
      const body = config.body
        ? parseWith(config.body, await readJsonBody(request), 'Invalid request')
        : undefined;

      const makeCtx = (handle: AppDb) =>
        ({
          request,
          requestId,
          method: request.method,
          db: handle,
          hasFullPlan,
          auth,
          query,
          body,
          params,
          searchParams,
          grid: () => {
            const parsed = parseGridQuery(searchParams);
            const first = parsed.issues[0];
            if (first) {
              const fieldErrors = Object.fromEntries(parsed.issues.map((i) => [i.param, [i.message]]));
              throw new AppError('VALIDATION', `Invalid query: ${first.param}: ${first.message}`, {
                fieldErrors,
              });
            }
            return parsed.query;
          },
          ip,
          rateIp,
          userAgent,
          actor: { userId, source: auth?.user.email ?? 'System' },
          audit: async (entry: Omit<AuditEntry, 'userId' | 'ip' | 'userAgent'>) =>
            await writeAudit(handle, { ...entry, userId, ip, userAgent }),
        }) as RouteCtx<
          Out<QS, Record<string, string>>,
          Out<BS, undefined>,
          Out<PS, Record<string, string>>,
          A
        >;

      const useTx = config.transaction ?? !isSafeMethod(request.method);
      // The viewer's UTC offset (x-tz-offset) scopes grid date chips to local days for this request.
      const tzOffset = parseTzOffset(request.headers.get(TZ_OFFSET_HEADER));
      // Mutations: one transaction holding the app write lock (withWriteTx = db.transaction + takeWriteLock).
      const run = async () =>
        await runWithTzOffset(tzOffset, async () =>
          useTx
            ? await withWriteTx(db, async (tx) => await config.handler(makeCtx(tx)))
            : await config.handler(makeCtx(db)),
        );
      // Bind the warehouse so getAppDb() anywhere below (incl. after()) resolves the same org.
      const value = tenantSchema ? await runWithTenant(tenantSchema, run) : await run();

      const response = toResponse(value, requestId, auth);
      status = response.status;
      return response;
    } catch (error: unknown) {
      const appError = toAppError(error);
      status = appError.status;
      errorForLog = appError.code === 'INTERNAL' ? error : undefined;
      return jsonError(appError, requestId);
    } finally {
      if (status === 403) await denied?.();
      const fields = { route, method: request.method, userId, ms: Date.now() - started, status, requestId };
      if (errorForLog !== undefined) log.error('request failed', { ...fields, err: errorForLog });
      else if (status >= 500) log.error('request', fields);
      else log.info('request', fields);
    }
  };
}

/**
 * `withApi()` — the single wrapper every `/api/v1` route handler uses.
 *
 * ```ts
 * export const PATCH = withApi(
 *   { permission: 'item:write', params: z.object({ itemId: z.uuid() }), body: patchItemSchema,
 *     audit: { action: 'item.updated', target: (ctx) => ({ type: 'item', id: ctx.params.itemId }) } },
 *   async (ctx) => itemsService.update(ctx.db, ctx.org.organization.id, ctx.params.itemId, ctx.body),
 * );
 * ```
 *
 * Pipeline: request id → origin check (mutations) → session → org membership → RBAC →
 * rate limit → Zod (params, query, body) → handler → envelope `{ ok, data, meta? }`.
 * Thrown `AppError`s map to `{ ok: false, error }`; anything else becomes a sanitized 500.
 *
 * Platform API tokens (`ks_pat_`) work only on routes that set `platformToken`; see
 * `services/platform-token-model.ts`. Their writes are logged, limited per token, and may be dry runs.
 *
 * Org scoping: the org is taken from route param `orgId`/`orgSlug` if present, else from the
 * `x-org-id` header. It is required whenever `permission` is set or `org: 'required'`.
 *
 * Not on `@kitstak/auth/route-runner` (T-13), because the runner's order cannot hold these without
 * changing an answer; `api.order.pinned.test.ts` pins the order here:
 * - the route params are read before the session's org is known, since they can name the org;
 * - a platform token is checked, charged and logged between the origin check and the session, and
 *   a refused write is logged with its code after each later check;
 * - the network policy, the rate limit and the body come between or after the runner's steps, and
 *   the rate limit headers go on refusals too;
 * - a locked plan is answered as a fixed 402 body and not thrown;
 * - a missing org answers 400 or 404, and optional and public routes run with no context at all.
 */
import { auditForbidden } from '@kitstak/db/forbidden';
import { runRequest } from '@kitstak/db/request-pool';
import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { recordAudit, type AuditEvent } from '@/server/audit';
import {
  getSessionFromHeaders,
  findOrgMembership,
  type OrgMembership,
  type Session,
} from '@/server/auth/session';
import { mustChangePassword } from '@/server/auth/password-change';
import { db, type Database } from '@/server/db';
import { orgAppAccess, orgCrmAccess } from '@/server/entitlements';
import { isPlanSafeMethod, PLAN_LOCKED_MESSAGE, PLAN_READ_ONLY_MESSAGE } from '@/server/plan-gate';
import { trustedOrigins } from '@/server/env';
import { ORG_HEADER, REQUEST_ID_HEADER, type ApiMeta } from '@/server/http/envelope';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  OrgRequiredError,
  toAppError,
  UnauthenticatedError,
} from '@/server/http/errors';
import { checkRequestOrigin, isMutatingMethod } from '@/server/http/origin';
import {
  clientIp,
  readJsonBody,
  searchParamsToObject,
  validate,
  DEFAULT_MAX_BODY_BYTES,
} from '@/server/http/request';
import { logger } from '@/server/logger';
import { enforceRateLimit, rateLimitHeaders, type RateLimitPolicyName } from '@/server/rate-limit';
import type { Permission } from '@/server/rbac';
import { crmAllows } from '@/server/rbac/authorize';
import { enforceNetworkPolicy } from '@/server/services/admin-org';
import { authenticateApiToken, type TokenPrincipal } from '@/server/services/admin-token-auth';
import {
  assertPlatformScope,
  authenticatePlatformToken,
  chargePlatformWrite,
  logPlatformWrite,
  runPlatformWrite,
  type PlatformTokenRoute,
} from '@/server/services/platform-token';
import { isPlatformBearer, wantsDryRun } from '@/server/services/platform-token-model';

type AnySchema = z.ZodType;

export interface ApiOptions {
  /** Default `'required'`. */
  readonly auth?: 'required' | 'optional' | 'none';
  /** Org membership resolution. Defaults to `'required'` for an RBAC permission, else `'optional'`. */
  readonly org?: 'required' | 'optional' | 'none';
  /** An RBAC grant requires membership. Session-only routes disallow tokens. Public routes require auth: 'none'. */
  readonly permission: Permission | 'session' | 'public';
  /** Policy name, or `false` to disable. Default: `'mutation'` for writes, `'default'` for reads. */
  readonly rateLimit?: RateLimitPolicyName | false;
  /** Rate-limit tokens consumed per call (bulk endpoints can charge more). */
  readonly rateLimitCost?: number;
  readonly params?: AnySchema;
  readonly query?: AnySchema;
  readonly body?: AnySchema;
  readonly maxBodyBytes?: number;
  /**
   * Marks a route that is not GET or HEAD but changes no business data (an export, a query sent
   * as POST, a "seen" marker). It keeps working while the plan is view only (docs/billing/SPEC.md
   * section 9.4). Every other POST, PATCH, PUT and DELETE is refused in view only.
   */
  readonly planRead?: boolean;
  /** ADR-017 explicit sibling reads check provider access before resource permissions. */
  readonly pickerProvider?: 'projects';
  /**
   * Accept platform API tokens (`ks_pat_`) here. Off by default: a route without it refuses them.
   * Needs `permission`. Never set it on a delete (docs/integration/AGENT_WRITE_API.md W7).
   */
  readonly platformToken?: PlatformTokenRoute;
  /** Audit a successful call (security-relevant actions only). */
  readonly audit?: {
    readonly action: string;
    readonly target?: (ctx: AuditTargetContext) => { readonly type: string; readonly id: string } | null;
    readonly metadata?: (ctx: AuditTargetContext) => Record<string, unknown>;
  };
}

type Infer<S> = S extends AnySchema ? z.output<S> : undefined;
type SessionFor<O extends ApiOptions> = O['auth'] extends 'optional' | 'none' ? Session | null : Session;
type OrgFor<O extends ApiOptions> = O['permission'] extends Permission
  ? OrgMembership
  : O['org'] extends 'required'
    ? OrgMembership
    : OrgMembership | null;

export interface ApiContext<O extends ApiOptions = ApiOptions> {
  readonly request: Request;
  readonly requestId: string;
  readonly ip: string | null;
  readonly session: SessionFor<O>;
  readonly signedInAt?: Date | string | null;
  readonly viaToken?: boolean;
  readonly user: SessionFor<O> extends Session ? Session['user'] : Session['user'] | null;
  readonly org: OrgFor<O>;
  readonly params: Infer<O['params']>;
  readonly query: Infer<O['query']>;
  readonly body: Infer<O['body']>;
  readonly db: Database;
  /** The platform API token of this request, or null (a browser session or a CRM token). */
  readonly platformToken: TokenPrincipal | null;
  /** Record an audit event scoped to the current org/actor. */
  audit(
    event: Omit<AuditEvent, 'orgId' | 'actorId' | 'ipAddress' | 'userAgent' | 'requestId'> & {
      orgId?: string;
    },
  ): Promise<void>;
}

export interface AuditTargetContext {
  readonly params: unknown;
  readonly body: unknown;
  readonly data: unknown;
}

const RESULT_BRAND: unique symbol = Symbol('kitstak.apiResult');

export interface ApiResult<T> {
  readonly [RESULT_BRAND]: true;
  readonly data: T;
  readonly meta?: ApiMeta;
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Return from a handler to set `meta`, a non-200 status or extra headers. */
export function apiResult<T>(
  data: T,
  init: { meta?: ApiMeta; status?: number; headers?: Record<string, string> } = {},
): ApiResult<T> {
  return { [RESULT_BRAND]: true, data, ...init };
}

function isApiResult(value: unknown): value is ApiResult<unknown> {
  return typeof value === 'object' && value !== null && RESULT_BRAND in value;
}

type RouteContext = { params: Promise<Record<string, string | string[] | undefined>> };
export type RouteHandler = (request: Request, context: RouteContext) => Promise<Response>;

const BASE_HEADERS: Readonly<Record<string, string>> = { 'Cache-Control': 'no-store' };

function errorResponse(error: AppError, requestId: string, extra: Record<string, string> = {}): Response {
  return NextResponse.json(
    { ok: false, error: error.toBody() },
    {
      status: error.status,
      headers: { ...BASE_HEADERS, ...extra, ...error.headers, [REQUEST_ID_HEADER]: requestId },
    },
  );
}

function pickOrgKey(
  rawParams: Record<string, string | string[] | undefined>,
  headers: Headers,
): string | null {
  for (const name of ['orgId', 'orgSlug'] as const) {
    const value = rawParams[name];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  const header = headers.get(ORG_HEADER);
  return header && header.trim().length > 0 ? header.trim() : null;
}

export function withApi<const O extends ApiOptions, T>(
  options: O,
  handler: (ctx: ApiContext<O>) => Promise<T | ApiResult<T> | Response> | T | ApiResult<T> | Response,
): RouteHandler {
  const authMode = options.auth ?? 'required';
  if (
    !options.permission ||
    (options.permission === 'public') !== (authMode === 'none') ||
    (options.permission === 'session' && authMode !== 'required')
  ) {
    throw new Error('withApi: missing or contradictory permission');
  }
  const permission =
    options.permission === 'session' || options.permission === 'public' ? undefined : options.permission;
  const orgMode = permission ? 'required' : (options.org ?? 'optional');
  if (options.platformToken && (!permission || authMode === 'none')) {
    throw new Error('withApi: platformToken needs a permission and a signed in caller');
  }

  return runRequest(async (request, routeContext) => {
    const requestId = request.headers.get(REQUEST_ID_HEADER)?.slice(0, 64) || crypto.randomUUID();
    const ip = clientIp(request.headers);
    const method = request.method.toUpperCase();
    let auditOrgId: string | null = null;
    let actorId: string | null = null;
    let rateHeaders: Record<string, string> = {};
    let rawParams: Awaited<RouteContext['params']> = {};
    // Set once a platform token is known on a write route, until its outcome is in the log.
    let platformWrite: TokenPrincipal | null = null;
    let dryRun = false;
    const logRefusal = async (token: TokenPrincipal | null, errorCode: string): Promise<void> => {
      if (token)
        await logPlatformWrite({ token, method, url: request.url, params: rawParams, dryRun, errorCode });
    };

    try {
      const origin = checkRequestOrigin(method, request.headers, request.url, trustedOrigins());
      if (!origin.ok) throw new ForbiddenError('Cross-origin request blocked', { reason: origin.reason });

      // Personal API tokens (`Authorization: Bearer ks_live_…`) take precedence over cookies.
      // Platform tokens (`ks_pat_…`) are refused before any lookup unless the route accepts them.
      const isPlatform = authMode !== 'none' && isPlatformBearer(request.headers);
      const platformRoute = isPlatform ? options.platformToken : undefined;
      if (isPlatform && !platformRoute) {
        throw new ForbiddenError('This endpoint does not accept platform API tokens', {
          reason: 'token_not_allowed',
        });
      }
      // A dry run must never turn into a real write because the caller is not a platform token.
      dryRun = isMutatingMethod(method) && wantsDryRun(request.headers);
      if (dryRun && platformRoute?.level !== 'write') {
        throw new BadRequestError('A dry run needs a platform API token on an endpoint that accepts one.');
      }
      rawParams = (await routeContext.params) ?? {};
      const tokenAuth: TokenPrincipal | null = platformRoute
        ? await authenticatePlatformToken(request.headers, ip)
        : authMode === 'none'
          ? null
          : await authenticateApiToken(request.headers);
      if (tokenAuth) {
        actorId = tokenAuth.session.user.id;
        auditOrgId = tokenAuth.orgId;
      }
      if (tokenAuth && platformRoute) {
        if (platformRoute.level === 'write') {
          // Every request counts, refused ones too, so a refused flood is not a flood of log rows.
          rateHeaders = chargePlatformWrite(tokenAuth);
          platformWrite = tokenAuth;
        }
        await assertPlatformScope(tokenAuth, platformRoute.level);
      }
      const session =
        authMode === 'none' ? null : (tokenAuth?.session ?? (await getSessionFromHeaders(request.headers)));
      if (authMode === 'required' && !session) throw new UnauthenticatedError();
      if (tokenAuth && !permission) {
        throw new ForbiddenError('This endpoint does not accept API tokens', { reason: 'token_not_allowed' });
      }
      actorId = session?.user.id ?? null;
      // A browser session still on an administrator-set password may not use the API: the page
      // guard alone would leave room to mint an API token that outlives the password change.
      // Tokens are unaffected (none can exist before the first change).
      if (session && !tokenAuth && (await mustChangePassword(session.user.id))) {
        throw new ForbiddenError('Choose a new password to continue', { reason: 'password_change_required' });
      }

      let membership: OrgMembership | null = null;
      if (orgMode !== 'none' && session) {
        const orgKey = pickOrgKey(rawParams, request.headers) ?? tokenAuth?.orgId ?? null;
        if (orgKey) {
          // org:read also protects CRM data (home, favorites, notifications).
          // Only explicitly membership-only or billing calls may skip CRM admission.
          const surface =
            options.permission === 'session' || permission === 'org:billing' ? 'membership' : 'crm';
          membership = await findOrgMembership(session.user.id, orgKey, surface);
          if (!membership) throw new NotFoundError('Organization');
          // A token only works inside the org it was issued for.
          if (tokenAuth && membership.organization.id !== tokenAuth.orgId)
            throw new NotFoundError('Organization');
          auditOrgId = membership.organization.id;
        }
      }
      if (orgMode === 'required' && !membership) {
        throw session ? new OrgRequiredError() : new UnauthenticatedError();
      }
      // Org IP allow-list (admin center → Security). Cached per org; no-op when disabled.
      if (membership) await enforceNetworkPolicy(membership.organization.id, ip);

      // Plan gate (docs/billing/CONTRACTS.md section 18), after org resolution and before RBAC.
      // Org-scoped calls need the `crm` module (dev/test default to allow-all, see
      // @/server/entitlements). Routes without an org in play (org: 'none', or optional with
      // none named) skip. Not in the plan: every call is refused. View only: reads pass, every
      // write is refused with one plain sentence. The 402 envelopes are fixed shape, outside
      // the AppError map.
      if (membership) {
        const access = await orgCrmAccess(membership.organization.id);
        if (access === 'locked') {
          await logRefusal(platformWrite, 'entitlement.missing');
          return NextResponse.json(
            {
              ok: false,
              error: { code: 'entitlement.missing', module: 'crm', message: PLAN_LOCKED_MESSAGE },
            },
            { status: 402, headers: { ...BASE_HEADERS, [REQUEST_ID_HEADER]: requestId } },
          );
        }
        if (access === 'read_only' && !isPlanSafeMethod(method) && options.planRead !== true) {
          await logRefusal(platformWrite, 'plan.read_only');
          return NextResponse.json(
            { ok: false, error: { code: 'plan.read_only', module: 'crm', message: PLAN_READ_ONLY_MESSAGE } },
            { status: 402, headers: { ...BASE_HEADERS, [REQUEST_ID_HEADER]: requestId } },
          );
        }
        const provider = options.pickerProvider;
        if (provider && (await orgAppAccess(membership.organization.id, provider)) === 'locked') {
          return NextResponse.json(
            {
              ok: false,
              error: {
                code: 'entitlement.missing',
                module: provider,
                message: 'Projects is unavailable for this organization.',
              },
            },
            { status: 402, headers: { ...BASE_HEADERS, [REQUEST_ID_HEADER]: requestId } },
          );
        }
      }

      const tokenDenied =
        tokenAuth !== null && permission !== undefined && !tokenAuth.permissions.has(permission);
      if (
        permission &&
        membership &&
        (tokenDenied ||
          // The central check (T-08): deny by default, through `authorize()` in @kitstak/permissions.
          !crmAllows(
            { orgId: membership.organization.id, userId: actorId ?? '' },
            membership.roles,
            permission,
            membership.assignments,
          ))
      ) {
        // AWAITED: fire-and-forget left the audit INSERT in flight when the 403 ended the
        // response; a serverless suspend then freezes it mid-query and wedges the pooled
        // connection (`recordAudit` never throws).
        await recordAudit({
          orgId: membership.organization.id,
          actorId,
          action: 'auth.forbidden',
          targetType: 'permission',
          targetId: permission,
          ipAddress: ip,
          userAgent: request.headers.get('user-agent'),
          requestId,
          metadata: {
            method,
            path: new URL(request.url).pathname,
            role: membership.role,
            ...(tokenAuth ? { via: 'api_token', tokenId: tokenAuth.tokenId, scopes: tokenAuth.scopes } : {}),
          },
        });
        throw new ForbiddenError(
          tokenDenied ? 'This API token does not have the scope for this request' : undefined,
          { permission: permission },
        );
      }
      if (tokenAuth && membership) {
        const covered = tokenAuth.permissions;
        membership = {
          ...membership,
          permissions: membership.permissions.filter((permission) => covered.has(permission)),
        };
      }

      // Platform token writes have their own limit (above, and by records below).
      if (options.rateLimit !== false && !platformWrite) {
        const policy = options.rateLimit ?? (isMutatingMethod(method) ? 'mutation' : 'default');
        const decision = enforceRateLimit(
          policy,
          // A platform token's reads do not use up its owner's own browser limit.
          platformRoute && tokenAuth ? `token:${tokenAuth.tokenId}` : (actorId ?? `ip:${ip ?? 'unknown'}`),
          options.rateLimitCost ?? 1,
        );
        rateHeaders = rateLimitHeaders(decision);
      }

      const params = options.params ? validate(options.params, rawParams, 'params') : undefined;
      const query = options.query
        ? validate(options.query, searchParamsToObject(new URL(request.url).searchParams), 'query')
        : undefined;
      const body = options.body
        ? validate(
            options.body,
            await readJsonBody(request, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
            'body',
          )
        : undefined;

      if (platformWrite && platformRoute) {
        const refusal = platformRoute.refuse?.(body) ?? null;
        if (refusal) throw new ForbiddenError(refusal, { reason: 'token_not_allowed' });
        const more = (platformRoute.records?.(body) ?? 1) - 1;
        if (more > 0) rateHeaders = chargePlatformWrite(platformWrite, more);
      }

      const ctx = {
        request,
        requestId,
        ip,
        session,
        viaToken: tokenAuth !== null,
        signedInAt: tokenAuth ? null : (session?.session.createdAt ?? null),
        user: session?.user ?? null,
        org: membership,
        params,
        query,
        body,
        db,
        platformToken: platformRoute ? tokenAuth : null,
        audit: (event) => {
          const orgId = event.orgId ?? membership?.organization.id;
          // The audit log writes outside `ctx.db`, so a dry run skips it.
          if (!orgId || dryRun) return Promise.resolve();
          return recordAudit({
            ...event,
            orgId,
            actorId,
            ipAddress: ip,
            userAgent: request.headers.get('user-agent'),
            requestId,
          });
        },
      } as ApiContext<O>;

      const respond = async (result: ApiResult<unknown>): Promise<Response> => {
        if (options.audit && membership) {
          const targetCtx: AuditTargetContext = { params, body, data: result.data };
          const target = options.audit.target?.(targetCtx) ?? null;
          await recordAudit({
            orgId: membership.organization.id,
            actorId,
            action: options.audit.action,
            targetType: target?.type,
            targetId: target?.id,
            ipAddress: ip,
            userAgent: request.headers.get('user-agent'),
            requestId,
            metadata: options.audit.metadata?.(targetCtx),
          });
        }

        const envelope = result.meta
          ? { ok: true, data: result.data ?? null, meta: result.meta }
          : { ok: true, data: result.data ?? null };
        return NextResponse.json(envelope, {
          status: result.status ?? 200,
          headers: { ...BASE_HEADERS, ...rateHeaders, ...result.headers, [REQUEST_ID_HEADER]: requestId },
        });
      };

      if (platformWrite) {
        const token = platformWrite;
        const result = await runPlatformWrite(
          { token, method, url: request.url, params: rawParams, dryRun },
          async (tx) => {
            const out = await handler({ ...ctx, db: tx });
            if (out instanceof Response)
              throw new Error('A platform token route must not return a raw Response');
            return isApiResult(out) ? out : apiResult(out as unknown);
          },
        );
        platformWrite = null;
        if (!dryRun) return await respond(result);
        return NextResponse.json(
          { ok: true, data: result.data ?? null, meta: { dryRun: true } },
          { headers: { ...BASE_HEADERS, ...rateHeaders, [REQUEST_ID_HEADER]: requestId } },
        );
      }

      const output = await handler(ctx);
      if (output instanceof Response) {
        output.headers.set(REQUEST_ID_HEADER, requestId);
        return output;
      }

      return await respond(isApiResult(output) ? output : apiResult(output as unknown));
    } catch (thrown) {
      const error = toAppError(thrown);
      if (!platformWrite && error.status === 403 && actorId && auditOrgId) {
        await auditForbidden('crm', actorId, auditOrgId, (work) => work(db));
      }
      if (error.code !== 'RATE_LIMITED') await logRefusal(platformWrite, error.code);
      if (error.status >= 500) {
        logger.error('api.unhandled_error', {
          requestId,
          method,
          path: new URL(request.url).pathname,
          orgId: auditOrgId,
          actorId,
          error: thrown,
        });
      }
      return errorResponse(error, requestId, rateHeaders);
    }
  });
}

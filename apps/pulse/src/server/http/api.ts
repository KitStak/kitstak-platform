/**
 * JSON route handler wrapper for /api/v1/*. Envelope: `{ data }` on success,
 * `{ error: { code, message, fields? } }` with the matching HTTP status on failure.
 *
 *   export const GET = apiRoute(async ({ ctx }) => listOrgPeople(ctx), { permission: 'pulse:read' });
 *
 * Auth: the shared KitStak session cookie, same-org only (the active org of the session).
 * The Pulse API is same origin by design: sibling apps read through `@kitstak/pulse-bridge` on
 * their own servers, so routes send no CORS headers. `cors: true` exists for the rare route that
 * must answer a trusted sibling origin (Portal, CRM, WMS, Projects) with credentials; every other
 * origin gets nothing. Writes pass the CSRF guard (`assertSafeOrigin`).
 *
 * CSV downloads use `csvResponse` (the JSON envelope does not apply to files).
 *
 * The order of the checks, the audit of a 403 and the error envelope live in
 * `@kitstak/auth/route-runner`. This file passes in what is Pulse's own: its session, plan gate,
 * org scope, permission check, sibling app check, address check, request guard and CORS headers.
 */
import 'server-only';
import { orgModuleAccess } from '@/server/entitlements';
import { requirePermission, type Permission } from '@/server/request-permission';
import { createRouteErrorResponse, createRouteRunner } from '@kitstak/auth/route-runner';
import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { assertAddressRefsReadable } from '@/server/domain/deleted';
import { assertPlanAllows, isPlanSafeMethod } from '@/server/plan-gate';
import { trustedOrigins } from '@/server/env';
import {
  jsonReader,
  CROSS_SITE_WRITE_MESSAGE,
  corsHeaders as trustedCorsHeaders,
  isAllowedWriteOrigin,
} from '@kitstak/auth/request-guards';
import { DomainError, forbidden, isDomainError } from '@/server/errors';
import { auditDenied, getApiContext, type PulseContext } from '@/server/session';

export interface ApiArgs<P> {
  readonly ctx: DomainContext;
  readonly context: PulseContext;
  readonly request: Request;
  readonly params: P;
  readonly searchParams: URLSearchParams;
}

export interface ApiOptions {
  /** X-4. Only for explicitly requested sibling data, never ambient app summaries. */
  readonly provider?: (query: URLSearchParams) => 'crm' | 'wms' | 'projects' | undefined;
  readonly permission: Permission;
  /** Allow credentialed calls from trusted sibling origins (Portal, CRM, WMS, Projects). */
  readonly cors?: boolean;
  /**
   * Marks a route that is not GET or HEAD but changes no business data (a query or an export sent
   * as POST). It keeps working while the plan is view only. Every other write method is refused.
   */
  readonly planRead?: boolean;
}

function corsHeaders(request: Request, enabled: boolean): Record<string, string> {
  return enabled ? trustedCorsHeaders(request, trustedOrigins) : {};
}

/** CSRF guard: writes must come from this app or a trusted sibling origin. */
function assertSafeOrigin(request: Request): void {
  if (!isAllowedWriteOrigin(request, trustedOrigins))
    throw new DomainError('FORBIDDEN', CROSS_SITE_WRITE_MESSAGE);
}

const toErrorResponse = createRouteErrorResponse<NextResponse>({
  app: 'pulse',
  isDomainError,
  json: (body, init) => NextResponse.json(body, init),
});

export function errorResponse(error: unknown, headers: Record<string, string> = {}): NextResponse {
  return toErrorResponse(error, { headers });
}

const routes = createRouteRunner<PulseContext, DomainContext>({
  getContext: (request) => getApiContext(request, forbidden),
  unauthenticated: (message) => new DomainError('UNAUTHENTICATED', message),
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org.id, kind),
  toDomainContext: (context) => toDomainContext(context),
  // The whole handler runs for one workspace: the database guard ties every statement to it.
  scope: (context, work) => withOrg(context.org.id, work),
  permission: 'in-scope',
  auditDenied: (context) => auditDenied(context),
});

type RouteContext<P> = { params: Promise<P> };

const META = Symbol('pulse.api.meta');
interface WithMeta<T> {
  readonly [META]: Readonly<Record<string, unknown>>;
  readonly data: T;
}

/** A list answer with paging facts next to it: `{ data, meta }` (meta is never inside `data`). */
export function withMeta<T>(data: T, meta: Readonly<Record<string, unknown>>): WithMeta<T> {
  return { [META]: meta, data };
}

function isWithMeta(value: unknown): value is WithMeta<unknown> {
  return typeof value === 'object' && value !== null && META in value;
}

export function apiRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P>) => Promise<T>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    const cors = corsHeaders(request, Boolean(options.cors));
    return routes.handle({
      request,
      route,
      guard: assertSafeOrigin,
      // Plan gate: not in the plan refuses everything; view only lets reads through and refuses
      // every other method, unless the route is marked as a read (`planRead`).
      write: () => !isPlanSafeMethod(request.method) && options.planRead !== true,
      prepare: async ({ context, searchParams }) => {
        const provider = options.provider?.(searchParams);
        if (provider && (await orgModuleAccess(context.org.id, provider, provider + '.app')) === 'locked') {
          throw new DomainError('NOT_ENTITLED', 'That app is unavailable for this workspace.');
        }
      },
      authorize: ({ ctx }) => requirePermission(ctx, options.permission),
      handler: async (args) => {
        // A deleted job or client named in the address is not there for most readers (domain/deleted.ts).
        await assertAddressRefsReadable(args.ctx, args.searchParams);
        return handler(args);
      },
      respond: (data): NextResponse => {
        const body = isWithMeta(data)
          ? { data: data.data ?? null, meta: data[META] }
          : { data: data ?? null };
        return NextResponse.json(body, { headers: cors });
      },
      fail: (error) => errorResponse(error, cors),
    });
  };
}

/** Preflight handler for CORS-enabled routes. */
export function corsPreflight() {
  return async (request: Request): Promise<NextResponse> =>
    new NextResponse(null, { status: 204, headers: corsHeaders(request, true) });
}

/** Parses a JSON body; throws VALIDATION on bad JSON. */
export const readJson = jsonReader((message) => new DomainError('VALIDATION', message));

/** Safe file name part: letters, digits, dot, dash and underscore only. */
function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'export.csv';
}

/**
 * A CSV file download. Adds the byte order mark Excel needs and never lets the browser cache it.
 * `body` is the finished CSV text (CRLF line ends, formula guard already applied by the writer).
 */
export function csvResponse(fileName: string, body: string): NextResponse {
  const withBom = body.startsWith('\uFEFF') ? body : `\uFEFF${body}`;
  return new NextResponse(withBom, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeFileName(fileName)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export { boolParam } from '@kitstak/auth/request-guards';

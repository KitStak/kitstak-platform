/**
 * JSON route handler wrapper for /api/v1/*. Envelope: `{ data }` on success,
 * `{ error: { code, message, fields? } }` with the matching HTTP status on failure.
 *
 *   export const GET = apiRoute(async ({ ctx, request, params }) => listSpaces(ctx), { permission: 'core.org.read' });
 *
 * Auth: the shared KitStak session cookie (works for same-site sibling apps), same-org only
 * (the active org of the session). Optional `cors: true` lets the trusted sibling origins
 * (Portal/CRM/WMS) call with credentials; every other origin gets no CORS headers.
 */
import { runRequest } from '@kitstak/db/request-pool';
import 'server-only';
import { orgSiblingLevel } from '@/server/entitlements';
import { requirePermission, type Permission } from '@/server/request-permission';
import { apiErrorBody } from '@kitstak/auth/domain-errors';
import { NextResponse } from 'next/server';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { trustedOrigins } from '@/server/env';
import {
  jsonReader,
  CROSS_SITE_WRITE_MESSAGE,
  corsHeaders as trustedCorsHeaders,
  isAllowedWriteOrigin,
} from '@kitstak/auth/request-guards';
import { DomainError, forbidden, isDomainError } from '@/server/errors';
import { assertPlanAllows, isPlanSafeMethod } from '@/server/plan-gate';
import { auditDenied, getApiContext, type ProjectsContext } from '@/server/session';

export interface ApiArgs<P> {
  readonly ctx: DomainContext;
  readonly context: ProjectsContext;
  readonly request: Request;
  readonly params: P;
  readonly searchParams: URLSearchParams;
}

export interface ApiOptions {
  /** X-4. Only for explicitly requested sibling data, never ambient app summaries. */
  readonly provider?: (query: URLSearchParams) => 'crm' | 'wms' | 'pulse' | undefined;
  readonly permission: Permission;
  /** Allow credentialed calls from trusted sibling origins (Portal/CRM/WMS). */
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

export function errorResponse(error: unknown, headers: Record<string, string> = {}): NextResponse {
  if (isDomainError(error)) {
    return NextResponse.json(apiErrorBody(error), { status: error.status, headers });
  }
  console.error('[projects] api error', error);
  return NextResponse.json(apiErrorBody(), { status: 500, headers });
}

type RouteContext<P> = { params: Promise<P> };

export function apiRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P>) => Promise<T>,
  options: ApiOptions,
) {
  return runRequest(async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    const cors = corsHeaders(request, Boolean(options.cors));
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      assertSafeOrigin(request);
      const context = await getApiContext(request, forbidden);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      // Plan gate: not in the plan refuses everything; view only lets reads through and refuses
      // every other method, unless the route is marked as a read (`planRead`).
      await assertPlanAllows(context.org.id, {
        write: !isPlanSafeMethod(request.method) && options.planRead !== true,
      });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      const searchParams = new URL(request.url).searchParams;
      const provider = options.provider?.(searchParams);
      if (
        provider &&
        (await orgSiblingLevel(context.org.id, provider, 'read', provider + '.app')) === 'off'
      ) {
        throw new DomainError('NOT_ENTITLED', 'That app is unavailable for this workspace.');
      }
      await requirePermission(ctx, options.permission, params);
      const data = await handler({
        ctx,
        context,
        request,
        params,
        searchParams,
      });
      return NextResponse.json({ data: data ?? null }, { headers: cors });
    } catch (error) {
      const response = errorResponse(error, cors);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
  });
}

/** Preflight handler for CORS-enabled routes. */
export function corsPreflight() {
  return async (request: Request): Promise<NextResponse> =>
    new NextResponse(null, { status: 204, headers: corsHeaders(request, true) });
}

/** Parses a JSON body; throws VALIDATION on bad JSON. */
export const readJson = jsonReader((message) => new DomainError('VALIDATION', message));

export { boolParam } from '@kitstak/auth/request-guards';

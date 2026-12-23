/**
 * JSON route handler wrapper for /api/v1/* (the Pulse pattern). Envelope: `{ data }` on success,
 * `{ error: { code, message, fields? } }` with the matching HTTP status on failure.
 *
 *   export const GET = apiRoute(async ({ ctx }) => crewAccessFor(ctx), { permission: 'membership' });
 *
 * Auth: the shared KitStak session cookie, the active org of the session. Same origin only:
 * sibling apps read Crew through `@kitstak/crew-bridge` on their own servers. Writes pass the CSRF
 * guard (`assertSafeOrigin`) and must send JSON. A workspace without Crew in its plan answers 402
 * NOT_ENTITLED, and a view only plan refuses writes with 402 `plan.read_only` (SPEC 3.4).
 *
 * The order of the checks, the audit of a 403 and the error envelope live in
 * `@kitstak/auth/route-runner`. This file passes in what is Crew's own: its session, plan gate,
 * permission check (before the org scope opens), org scope, request guards, request id and files.
 */
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { createRouteErrorResponse, createRouteRunner } from '@kitstak/auth/route-runner';
import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { assertPlanAllows, isPlanSafeMethod } from '@/server/plan-gate';
import { trustedOrigins } from '@/server/env';
import { jsonReader, CROSS_SITE_WRITE_MESSAGE, isAllowedWriteOrigin } from '@kitstak/auth/request-guards';
import { DomainError, forbidden, isDomainError, notFound } from '@/server/errors';
import { auditDenied, getApiContext, type CrewContext } from '@/server/session';

export interface ApiArgs<P> {
  readonly ctx: DomainContext;
  readonly context: CrewContext;
  readonly request: Request;
  readonly params: P;
  readonly searchParams: URLSearchParams;
}

/** CSRF guard: writes must come from this app or a trusted sibling origin. */
export function assertSafeOrigin(request: Request): void {
  if (!isAllowedWriteOrigin(request, trustedOrigins))
    throw new DomainError('FORBIDDEN', CROSS_SITE_WRITE_MESSAGE);
}

/** Writes carry JSON (SPEC 8.8). */
function assertJsonBody(request: Request): void {
  if (isPlanSafeMethod(request.method)) return;
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\b/i.test(type)) throw new DomainError('VALIDATION', 'Send the request as JSON.');
}

const toErrorResponse = createRouteErrorResponse<NextResponse>({
  app: 'crew',
  isDomainError,
  json: (body, init) => NextResponse.json(body, init),
});

export function errorResponse(error: unknown, requestId?: string): NextResponse {
  return toErrorResponse(error, { logged: (error) => ({ requestId, error }) });
}

const routes = createRouteRunner<CrewContext, DomainContext>({
  getContext: (request) => getApiContext(request, forbidden),
  unauthenticated: (message) => new DomainError('UNAUTHENTICATED', message),
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind),
  toDomainContext: (context) => toDomainContext(context),
  // The whole handler runs for one workspace: the database guard ties every statement to it.
  scope: (context, work) => withOrg(context.org.id, work),
  permission: 'before-scope',
  auditDenied: (context) => auditDenied(context),
});

/** The id the platform gave the request, or one made here. It is logged with an unknown error. */
function requestIdOf(request: Request): string {
  return request.headers.get('x-vercel-id') ?? crypto.randomUUID();
}

interface ApiOptions {
  readonly permission: Permission;
}
type RouteContext<P> = { params: Promise<P> };

export function apiRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P>) => Promise<T>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    const requestId = requestIdOf(request);
    return routes.handle({
      request,
      route,
      guard: (request) => {
        assertSafeOrigin(request);
        assertJsonBody(request);
      },
      write: () => !isPlanSafeMethod(request.method),
      authorize: ({ ctx }) => requirePermission(ctx, options.permission),
      handler,
      respond: (data): NextResponse => NextResponse.json({ data: data ?? null }),
      fail: (error) => errorResponse(error, requestId),
    });
  };
}

/** Parses a JSON body; throws VALIDATION on bad JSON. */
export const readJson = jsonReader((message) => new DomainError('VALIDATION', message));

/** A CSV download for a signed in reader (SPEC 8.8 `GET /api/v1/export/<stream>.csv`): same checks as `apiRoute`, a file instead of JSON. */
export function csvRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<{ readonly fileName: string; readonly csv: string }>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<Response> => {
    const requestId = requestIdOf(request);
    return routes.handle({
      request,
      route,
      write: () => false,
      authorize: ({ ctx }) => requirePermission(ctx, options.permission),
      handler,
      respond: (file): Response => {
        const safeName = file.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
        return new Response(file.csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${safeName}"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      },
      fail: (error) => errorResponse(error, requestId),
    });
  };
}

/** Same origin check as JSON writes, for a file upload (multipart form data, never JSON). */
function assertSafeUpload(request: Request): void {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    throw new DomainError('VALIDATION', 'Send the file as a form upload.');
  }
  assertSafeOrigin(request);
}

/** The uploaded form. Read after the permission check, so a refused caller's body is never read. */
async function uploadedForm(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    throw new DomainError('VALIDATION', 'The file did not arrive. Try again.');
  }
}

/**
 * A file upload route (the photo or PDF of a card): multipart form data from this app or a trusted
 * sibling, then the same session and preview gate as `apiRoute`, answered with the JSON envelope. The
 * domain function checks the role.
 */
export function apiUploadRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P> & { readonly form: FormData }) => Promise<T>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    const requestId = requestIdOf(request);
    return routes.handle({
      request,
      route,
      guard: assertSafeUpload,
      write: () => true,
      authorize: ({ ctx }) => requirePermission(ctx, options.permission),
      prepare: () => uploadedForm(request),
      handler: (args, _granted, form) => handler({ ...args, form }),
      respond: (data): NextResponse => NextResponse.json({ data: data ?? null }),
      fail: (error) => errorResponse(error, requestId),
    });
  };
}

export interface FileAnswer {
  readonly fileName: string;
  readonly contentType: string;
  readonly body: Uint8Array | ReadableStream<Uint8Array>;
  /** Show in the browser (a photo or PDF preview) instead of saving. */
  readonly inline?: boolean;
}

/** A file download for a signed in reader (a card copy): same checks as `csvRoute`, never cached. */
export function apiFileRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<FileAnswer>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<Response> => {
    const requestId = requestIdOf(request);
    return routes.handle({
      request,
      route,
      write: () => false,
      // Match readCard's response for an inaccessible card without reading the file.
      authorize: async ({ ctx }) => {
        try {
          await requirePermission(ctx, options.permission);
        } catch (error) {
          if (isDomainError(error) && error.code === 'FORBIDDEN') throw notFound('That file');
          throw error;
        }
      },
      handler,
      respond: (file): Response => {
        const safeName = file.fileName.replace(/[^A-Za-z0-9._ -]/g, '_');
        return new Response(file.body instanceof ReadableStream ? file.body : Buffer.from(file.body), {
          status: 200,
          headers: {
            'content-type': file.contentType,
            'content-disposition': `${file.inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-security-policy':
              "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
          },
        });
      },
      fail: (error) => errorResponse(error, requestId),
    });
  };
}

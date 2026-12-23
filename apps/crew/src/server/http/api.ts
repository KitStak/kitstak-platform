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
 */
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { apiErrorBody } from '@kitstak/auth/domain-errors';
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

export function errorResponse(error: unknown, requestId?: string): NextResponse {
  if (isDomainError(error)) {
    return NextResponse.json(apiErrorBody(error), { status: error.status });
  }
  console.error('[crew] api error', { requestId, error });
  return NextResponse.json(apiErrorBody(), { status: 500 });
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
    const requestId = request.headers.get('x-vercel-id') ?? crypto.randomUUID();
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      assertSafeOrigin(request);
      assertJsonBody(request);
      const context = await getApiContext(request, forbidden);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: !isPlanSafeMethod(request.method) });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      await requirePermission(ctx, options.permission);
      const searchParams = new URL(request.url).searchParams;
      // The whole handler runs for one workspace: the database guard ties every statement to it.
      const data = await withOrg(context.org.id, () =>
        handler({ ctx, context, request, params, searchParams }),
      );
      return NextResponse.json({ data: data ?? null });
    } catch (error) {
      const response = errorResponse(error, requestId);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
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
    const requestId = request.headers.get('x-vercel-id') ?? crypto.randomUUID();
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      const context = await getApiContext(request, forbidden);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: false });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      await requirePermission(ctx, options.permission);
      const searchParams = new URL(request.url).searchParams;
      const file = await withOrg(context.org.id, () =>
        handler({ ctx, context, request, params, searchParams }),
      );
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
    } catch (error) {
      const response = errorResponse(error, requestId);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
  };
}

/** Same origin check as JSON writes, for a file upload (multipart form data, never JSON). */
function assertSafeUpload(request: Request): void {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    throw new DomainError('VALIDATION', 'Send the file as a form upload.');
  }
  assertSafeOrigin(request);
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
    const requestId = request.headers.get('x-vercel-id') ?? crypto.randomUUID();
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      assertSafeUpload(request);
      const context = await getApiContext(request, forbidden);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: true });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      await requirePermission(ctx, options.permission);
      const searchParams = new URL(request.url).searchParams;
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw new DomainError('VALIDATION', 'The file did not arrive. Try again.');
      }
      const data = await withOrg(context.org.id, () =>
        handler({ ctx, context, request, params, searchParams, form }),
      );
      return NextResponse.json({ data: data ?? null });
    } catch (error) {
      const response = errorResponse(error, requestId);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
  };
}

export interface FileAnswer {
  readonly fileName: string;
  readonly contentType: string;
  /** A stream is sent as it is produced ("Export everything"); bytes are sent whole. */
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
    const requestId = request.headers.get('x-vercel-id') ?? crypto.randomUUID();
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      const context = await getApiContext(request, forbidden);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: false });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      // Match readCard's response for an inaccessible card without reading the file.
      try {
        await requirePermission(ctx, options.permission);
      } catch (error) {
        if (isDomainError(error) && error.code === 'FORBIDDEN') throw notFound('That file');
        throw error;
      }
      const searchParams = new URL(request.url).searchParams;
      const file = await withOrg(context.org.id, () =>
        handler({ ctx, context, request, params, searchParams }),
      );
      const safeName = file.fileName.replace(/[^A-Za-z0-9._ -]/g, '_');
      return new Response(file.body instanceof ReadableStream ? file.body : Buffer.from(file.body), {
        status: 200,
        headers: {
          'content-type': file.contentType,
          'content-disposition': `${file.inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        },
      });
    } catch (error) {
      const response = errorResponse(error, requestId);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
  };
}

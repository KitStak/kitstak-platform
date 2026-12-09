/**
 * JSON route handler wrapper for /api/v1/*. Envelope: `{ data }` on success,
 * `{ error: { code, message, fields? } }` with the matching HTTP status on failure.
 *
 *   export const GET = apiRoute(async ({ ctx }) => listOrgPeople(ctx));
 *
 * Auth: the shared KitStak session cookie, same-org only (the active org of the session).
 * The Ledger API is same origin only (SPEC 9.9): sibling apps read through `@kitstak/ledger-bridge`
 * on their own servers, so routes send no CORS headers. Every call checks the session, the plan
 * gate (`assertPlanAllows`: 402 NOT_ENTITLED when Ledger is not in the plan, 402 `plan.read_only`
 * for a write in view only) and, when the route names one, a Ledger right.
 * Writes also pass the CSRF guard (`assertSafeOrigin`) and must send `Content-Type: application/json`.
 *
 * CSV downloads use `csvResponse` (the JSON envelope does not apply to files).
 */
import 'server-only';
import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { ledgerAccessFor } from '@/server/domain/access';
import { asDomainError } from '@/server/domain/posting';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { assertPlanAllows, isPlanSafeMethod } from '@/server/plan-gate';
import { trustedOrigins } from '@/server/env';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import type { LedgerRight } from '@/lib/permissions';
import { DomainError, isDomainError } from '@/server/errors';
import { getApiContext, type LedgerContext } from '@/server/session';

export interface ApiArgs<P> {
  readonly ctx: DomainContext;
  readonly context: LedgerContext;
  readonly access: LedgerAccess;
  readonly request: Request;
  readonly params: P;
  readonly searchParams: URLSearchParams;
}

export interface ApiOptions {
  /** Allow credentialed calls from trusted sibling origins. Off for every Ledger route today. */
  readonly cors?: boolean;
  /** The person needs any one of these rights (403 otherwise). Omitted: any Ledger role. */
  readonly rights?: readonly LedgerRight[];
}

function corsHeaders(request: Request, enabled: boolean): Record<string, string> {
  if (!enabled) return {};
  const origin = request.headers.get('origin');
  if (!origin) return {};
  let allowed: string[] = [];
  try {
    allowed = trustedOrigins();
  } catch {
    return {};
  }
  if (!allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

const isRead = (method: string): boolean => method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

/** CSRF guard: writes must come from this app or a trusted sibling origin, as JSON. */
function assertSafeOrigin(request: Request): void {
  if (isRead(request.method)) return;
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new DomainError('VALIDATION', 'Send the request as JSON.');
  }
  const origin = request.headers.get('origin');
  if (origin) {
    let allowed: string[] = [];
    try {
      allowed = trustedOrigins();
    } catch {
      allowed = [];
    }
    if (origin === new URL(request.url).origin || allowed.includes(origin)) return;
    throw new DomainError(
      'FORBIDDEN',
      'This request came from a site that is not allowed to change your data.',
    );
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new DomainError(
      'FORBIDDEN',
      'This request came from a site that is not allowed to change your data.',
    );
  }
}

export function errorResponse(caught: unknown, headers: Record<string, string> = {}): NextResponse {
  const error = asDomainError(caught);
  if (isDomainError(error)) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
        },
      },
      { status: error.status, headers },
    );
  }
  console.error('[ledger] api error', error);
  return NextResponse.json(
    { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
    { status: 500, headers },
  );
}

type RouteContext<P> = { params: Promise<P> };

const META = Symbol('ledger.api.meta');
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
  options: ApiOptions = {},
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    const cors = corsHeaders(request, Boolean(options.cors));
    try {
      assertSafeOrigin(request);
      const context = await getApiContext(request);
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      // Plan gate (SPEC 3.1): not in the plan answers 402 NOT_ENTITLED, view only refuses writes.
      await assertPlanAllows(context.org, { write: !isPlanSafeMethod(request.method) });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      const searchParams = new URL(request.url).searchParams;
      // The whole handler runs for one workspace: the database guard ties every statement to it.
      const data = await withOrg(context.org.id, async () => {
        const access = await ledgerAccessFor(ctx);
        if (access.role === 'none') throw new DomainError('FORBIDDEN', 'Ask an admin for access to Ledger.');
        if (options.rights && !options.rights.some((right) => access.rights.includes(right))) {
          throw new DomainError('FORBIDDEN', "Your Ledger role doesn't include this.");
        }
        return handler({ ctx, context, access, request, params, searchParams });
      });
      const body = isWithMeta(data) ? { data: data.data ?? null, meta: data[META] } : { data: data ?? null };
      return NextResponse.json(body, { headers: cors });
    } catch (error) {
      return errorResponse(error, cors);
    }
  };
}

/**
 * A CSV download route: the same session, plan gate and rights checks as `apiRoute`, but the
 * handler returns a file. Errors still answer with the JSON envelope.
 */
export function apiCsvRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<{ readonly fileName: string; readonly csv: string }>,
  options: ApiOptions = {},
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    try {
      const context = await getApiContext(request);
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: false });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      const searchParams = new URL(request.url).searchParams;
      const file = await withOrg(context.org.id, async () => {
        const access = await ledgerAccessFor(ctx);
        if (access.role === 'none') throw new DomainError('FORBIDDEN', 'Ask an admin for access to Ledger.');
        if (options.rights && !options.rights.some((right) => access.rights.includes(right))) {
          throw new DomainError('FORBIDDEN', "Your Ledger role doesn't include this.");
        }
        return handler({ ctx, context, access, request, params, searchParams });
      });
      return csvResponse(file.fileName, file.csv);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/** Preflight handler for CORS-enabled routes. */
export function corsPreflight() {
  return async (request: Request): Promise<NextResponse> =>
    new NextResponse(null, { status: 204, headers: corsHeaders(request, true) });
}

/** Parses a JSON body; throws VALIDATION on bad JSON. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError('VALIDATION', 'The request body must be valid JSON.');
  }
}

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

export function boolParam(value: string | null, fallback: boolean): boolean {
  if (value === null) return fallback;
  return value === '1' || value === 'true';
}

export interface FileAnswer {
  readonly fileName: string;
  readonly contentType: string;
  readonly body: Uint8Array;
  /** Show in the browser (a PDF preview) instead of saving. */
  readonly inline?: boolean;
}

/** A file answer (a PDF), never cached, with a safe file name. */
export function fileResponse(file: FileAnswer, headers: Record<string, string> = {}): NextResponse {
  return new NextResponse(Buffer.from(file.body), {
    status: 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': `${file.inline ? 'inline' : 'attachment'}; filename="${safeFileName(file.fileName)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

/** A file download route (an invoice PDF): the same session, plan gate and rights checks as `apiRoute`. */
export function apiFileRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<FileAnswer>,
  options: ApiOptions = {},
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    try {
      const context = await getApiContext(request);
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: false });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      const searchParams = new URL(request.url).searchParams;
      const file = await withOrg(context.org.id, async () => {
        const access = await ledgerAccessFor(ctx);
        if (access.role === 'none') throw new DomainError('FORBIDDEN', 'Ask an admin for access to Ledger.');
        if (options.rights && !options.rights.some((right) => access.rights.includes(right))) {
          throw new DomainError('FORBIDDEN', "Your Ledger role doesn't include this.");
        }
        return handler({ ctx, context, access, request, params, searchParams });
      });
      return fileResponse(file);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/** Same origin check as JSON writes, for a file upload (multipart form data, never JSON). */
function assertSafeUpload(request: Request): void {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    throw new DomainError('VALIDATION', 'Send the file as a form upload.');
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new DomainError(
      'FORBIDDEN',
      'This request came from a site that is not allowed to change your data.',
    );
  }
  if (!origin && request.headers.get('sec-fetch-site') === 'cross-site') {
    throw new DomainError(
      'FORBIDDEN',
      'This request came from a site that is not allowed to change your data.',
    );
  }
}

/**
 * A file upload route (a photo or PDF of a bill): multipart form data from this app only, then the
 * same session, plan gate and rights checks as `apiRoute`, answered with the JSON envelope.
 */
export function apiUploadRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P> & { readonly form: FormData }) => Promise<T>,
  options: ApiOptions = {},
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> => {
    try {
      assertSafeUpload(request);
      const context = await getApiContext(request);
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      await assertPlanAllows(context.org, { write: true });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      const searchParams = new URL(request.url).searchParams;
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw new DomainError('VALIDATION', 'The file did not arrive. Try again.');
      }
      const data = await withOrg(context.org.id, async () => {
        const access = await ledgerAccessFor(ctx);
        if (access.role === 'none') throw new DomainError('FORBIDDEN', 'Ask an admin for access to Ledger.');
        if (options.rights && !options.rights.some((right) => access.rights.includes(right))) {
          throw new DomainError('FORBIDDEN', "Your Ledger role doesn't include this.");
        }
        return handler({ ctx, context, access, request, params, searchParams, form });
      });
      return NextResponse.json({ data: data ?? null });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

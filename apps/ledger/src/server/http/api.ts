/**
 * JSON route handler wrapper for /api/v1/*. Envelope: `{ data }` on success,
 * `{ error: { code, message, fields? } }` with the matching HTTP status on failure.
 *
 *   export const GET = apiRoute(async ({ ctx }) => listOrgPeople(ctx), { permission: 'role' });
 *
 * Auth: the shared KitStak session cookie, same-org only (the active org of the session).
 * The Ledger API is same origin only (SPEC 9.9): sibling apps read through `@kitstak/ledger-bridge`
 * on their own servers, so routes send no CORS headers. Every call checks the session, the plan
 * gate (`assertPlanAllows`: 402 NOT_ENTITLED when Ledger is not in the plan, 402 `plan.read_only`
 * for a write in view only) and a mandatory Ledger role or right.
 * Writes also pass the CSRF guard (`assertSafeOrigin`) and must send `Content-Type: application/json`.
 *
 * CSV downloads use `csvResponse` (the JSON envelope does not apply to files).
 *
 * The order of the checks, the audit of a 403 and the error envelope live in
 * `@kitstak/auth/route-runner`. This file passes in what is Ledger's own: its session, plan gate,
 * org scope, role and right check (inside the scope, with the first setup), request guards and files.
 */
import 'server-only';
import { createRouteErrorResponse, createRouteRunner } from '@kitstak/auth/route-runner';
import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { ledgerAccessFor } from '@/server/domain/access';
import { asDomainError } from '@/server/domain/posting';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { assertPlanAllows, isPlanSafeMethod } from '@/server/plan-gate';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import { trustedOrigins } from '@/server/env';
import {
  jsonReader,
  CROSS_SITE_WRITE_MESSAGE,
  corsHeaders as trustedCorsHeaders,
  isAllowedOrigin,
  isSafeMethod,
} from '@kitstak/auth/request-guards';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import type { LedgerRight } from '@/lib/permissions';
import { DomainError, forbidden, isDomainError } from '@/server/errors';
import { auditDenied, getApiContext, type LedgerContext } from '@/server/session';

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
  /** The person needs any one of these rights (403 otherwise). Use 'role' for any Ledger role. */
  readonly permission: readonly LedgerRight[] | 'role';
}

function corsHeaders(request: Request, enabled: boolean): Record<string, string> {
  return enabled ? trustedCorsHeaders(request, trustedOrigins) : {};
}

/** CSRF guard: writes must come from this app or a trusted sibling origin, as JSON. */
function assertSafeOrigin(request: Request): void {
  if (isSafeMethod(request.method)) return;
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new DomainError('VALIDATION', 'Send the request as JSON.');
  }
  if (!isAllowedOrigin(request, trustedOrigins)) throw new DomainError('FORBIDDEN', CROSS_SITE_WRITE_MESSAGE);
}

const toErrorResponse = createRouteErrorResponse<NextResponse>({
  app: 'ledger',
  isDomainError,
  mapError: (error) => asDomainError(error),
  json: (body, init) => NextResponse.json(body, init),
});

export function errorResponse(caught: unknown, headers: Record<string, string> = {}): NextResponse {
  return toErrorResponse(caught, { headers });
}

const routes = createRouteRunner<LedgerContext, DomainContext>({
  getContext: (request) => getApiContext(request, forbidden),
  unauthenticated: (message) => new DomainError('UNAUTHENTICATED', message),
  // Plan gate (SPEC 3.1): not in the plan answers 402 NOT_ENTITLED, view only refuses writes.
  assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind),
  toDomainContext: (context) => toDomainContext(context),
  // The whole handler runs for one workspace: the database guard ties every statement to it.
  scope: (context, work) => withOrg(context.org.id, work),
  permission: 'in-scope',
  auditDenied: (context) => auditDenied(context),
});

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

async function requireApiPermission(ctx: DomainContext, permission: ApiOptions['permission']) {
  const access = await ledgerAccessFor(ctx);
  if (!access.rights.length) throw new DomainError('FORBIDDEN', 'Ask an admin for access to Ledger.');
  if (permission !== 'role' && (!permission || !ledgerAllows(ctx, access.assignments, ...permission))) {
    throw new DomainError('FORBIDDEN', "Your Ledger role doesn't include this.");
  }
  // The first call for an org may come before its shell ever loaded: its defaults are made here
  // (SPEC 4), after the plan gate and the role check, so a refused caller makes nothing.
  await ensureLedgerSetup(ctx.orgId);
  return access;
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
      write: () => !isPlanSafeMethod(request.method),
      authorize: ({ ctx }) => requireApiPermission(ctx, options.permission),
      handler: (args, access) => handler({ ...args, access }),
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

/**
 * A CSV download route: the same session, plan gate and rights checks as `apiRoute`, but the
 * handler returns a file. Errors still answer with the JSON envelope.
 */
export function apiCsvRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<{ readonly fileName: string; readonly csv: string }>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> =>
    routes.handle({
      request,
      route,
      write: () => false,
      authorize: ({ ctx }) => requireApiPermission(ctx, options.permission),
      handler: (args, access) => handler({ ...args, access }),
      respond: (file): NextResponse => csvResponse(file.fileName, file.csv),
      fail: (error) => errorResponse(error),
    });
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

export interface FileAnswer {
  readonly fileName: string;
  readonly contentType: string;
  /** A stream is sent as it is produced ("Download everything"); bytes are sent whole. */
  readonly body: Uint8Array | ReadableStream<Uint8Array>;
  /** Show in the browser (a PDF preview) instead of saving. */
  readonly inline?: boolean;
}

/** A file answer (a PDF), never cached, with a safe file name. */
export function fileResponse(file: FileAnswer, headers: Record<string, string> = {}): NextResponse {
  return new NextResponse(file.body instanceof ReadableStream ? file.body : Buffer.from(file.body), {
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
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> =>
    routes.handle({
      request,
      route,
      write: () => false,
      authorize: ({ ctx }) => requireApiPermission(ctx, options.permission),
      handler: (args, access) => handler({ ...args, access }),
      respond: (file): NextResponse => fileResponse(file),
      fail: (error) => errorResponse(error),
    });
}

/** Same origin check as JSON writes, for a file upload (multipart form data, never JSON). */
function assertSafeUpload(request: Request): void {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    throw new DomainError('VALIDATION', 'Send the file as a form upload.');
  }
  // Uploads come from Ledger's own pages only: no trusted sibling.
  if (!isAllowedOrigin(request)) throw new DomainError('FORBIDDEN', CROSS_SITE_WRITE_MESSAGE);
}

/** The uploaded form. Read after the plan gate and before the org scope and the role check. */
async function uploadedForm(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    throw new DomainError('VALIDATION', 'The file did not arrive. Try again.');
  }
}

/**
 * A file upload route (a photo or PDF of a bill): multipart form data from this app only, then the
 * same session, plan gate and rights checks as `apiRoute`, answered with the JSON envelope.
 */
export function apiUploadRoute<P = Record<string, never>, T = unknown>(
  handler: (args: ApiArgs<P> & { readonly form: FormData }) => Promise<T>,
  options: ApiOptions,
) {
  return async (request: Request, route: RouteContext<P>): Promise<NextResponse> =>
    routes.handle({
      request,
      route,
      guard: assertSafeUpload,
      write: () => true,
      authorize: ({ ctx }) => requireApiPermission(ctx, options.permission),
      prepare: () => uploadedForm(request),
      handler: (args, access, form) => handler({ ...args, access, form }),
      respond: (data): NextResponse => NextResponse.json({ data: data ?? null }),
      fail: (error) => errorResponse(error),
    });
}

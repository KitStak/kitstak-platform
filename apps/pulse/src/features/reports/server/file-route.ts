/**
 * Route wrapper for downloads (CSV files, pages to print). Same checks as `apiRoute` (session,
 * active org, `pulse` entitlement), but the handler may answer with a finished file `Response`.
 * Anything else it returns is sent in the usual `{ data }` envelope; errors use the JSON envelope.
 */
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { NextResponse } from 'next/server';
import { toDomainContext } from '@/server/domain/_shared';
import { assertAddressRefsReadable } from '@/server/domain/deleted';
import { assertPlanAllows } from '@/server/plan-gate';
import { DomainError } from '@/server/errors';
import { errorResponse, type ApiArgs } from '@/server/http/api';
import { PRINT_PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/csp';
import { auditDenied, getApiContext } from '@/server/session';

export function fileRoute<P = Record<string, never>>(
  handler: (args: ApiArgs<P>) => Promise<unknown>,
  options: { permission: Permission },
) {
  return async (request: Request, route: { params: Promise<P> }): Promise<Response> => {
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    let response: Response;
    try {
      const context = await getApiContext(request);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      // Downloads and print pages are reads: they keep working while the plan is view only.
      await assertPlanAllows(context.org.id, { write: false });
      const params = route?.params ? await route.params : ({} as P);
      const ctx = toDomainContext(context);
      await requirePermission(ctx, options.permission);
      const searchParams = new URL(request.url).searchParams;
      // A deleted job or client named in the address is not there for most readers (domain/deleted.ts).
      await assertAddressRefsReadable(ctx, searchParams);
      const result = await handler({ ctx, context, request, params, searchParams });
      response =
        result instanceof Response
          ? result
          : NextResponse.json({ data: result ?? null }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      response = errorResponse(error);
    }
    if (verified && response.status === 403) await auditDenied(verified);
    return response;
  };
}

/** A self contained HTML page (a report to print). Scripts and outside files are locked down. */
export function htmlResponse(body: string): NextResponse {
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': PRINT_PAGE_CONTENT_SECURITY_POLICY,
    },
  });
}

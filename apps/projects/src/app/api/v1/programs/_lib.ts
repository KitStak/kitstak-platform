/**
 * Helpers for the program routes (docs/programs/SPEC.md 4.7): query parsing and file downloads.
 * File routes use the same session and plan checks as `apiRoute`, then answer with the file.
 */
import { runRequest } from '@kitstak/db/request-pool';
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { NextResponse } from 'next/server';
import { isRealDate } from '@kitstak/programs-engine';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { DomainError } from '@/server/errors';
import { errorResponse } from '@/server/http/api';
import { assertPlanAllows } from '@/server/plan-gate';
import { auditDenied, getApiContext } from '@/server/session';

export const ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function dateParam(value: string | null): string | undefined {
  return value && isRealDate(value) ? value : undefined;
}

export function monthParam(value: string | null): string | undefined {
  return value && ISO_MONTH.test(value) ? value : undefined;
}

export function listParam(value: string | null): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items.slice(0, 100) : undefined;
}

export function requireMonth(value: string | null): string {
  const month = monthParam(value);
  if (!month) throw new DomainError('VALIDATION', 'Pick a month.', { month: 'Pick a month.' });
  return month;
}

export interface FileBody {
  readonly filename: string;
  readonly body: string | Uint8Array;
  readonly contentType: string;
}

/** A download route: `Content-Disposition: attachment; filename="..."`. */
export function fileRoute<P>(
  handler: (args: {
    ctx: DomainContext;
    params: P;
    searchParams: URLSearchParams;
    request: Request;
  }) => Promise<FileBody>,
  options: { permission: Permission },
) {
  return runRequest(async (request: Request, route: { params: Promise<P> }): Promise<Response> => {
    let verified: Parameters<typeof auditDenied>[0] | null = null;
    try {
      const context = await getApiContext(request);
      verified = context;
      if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to continue.');
      // A download is a read: it works in view only and is refused when Projects is not in the plan (F-156).
      await assertPlanAllows(context.org.id, { write: false });
      const ctx = toDomainContext(context);
      const params = await route.params;
      await requirePermission(ctx, options.permission, params);
      const file = await handler({ ctx, params, searchParams: new URL(request.url).searchParams, request });
      const body =
        typeof file.body === 'string'
          ? file.body
          : new Blob([new Uint8Array(file.body)], { type: file.contentType });
      return new NextResponse(body, {
        headers: {
          'Content-Type': file.contentType,
          'Content-Disposition': `attachment; filename="${file.filename.replace(/"/g, '')}"`,
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      const response = errorResponse(error);
      if (verified && response.status === 403) await auditDenied(verified);
      return response;
    }
  });
}

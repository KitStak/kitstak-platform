/**
 * The Portal's API errors, in the one contract (`@kitstak/contracts/api-error`): every failed JSON
 * answer carries `error: { code, message }`. The code follows from the HTTP status unless a route
 * names its own (the scheduler routes do, so a log line says which guard refused).
 */
import { apiError, type ApiError } from '@kitstak/contracts/api-error';

const BY_STATUS = {
  400: { code: 'VALIDATION', message: 'That request could not be read.' },
  401: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' },
  403: { code: 'FORBIDDEN', message: "You don't have permission to do that." },
  404: { code: 'NOT_FOUND', message: 'Not found.' },
  429: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute and try again.' },
  500: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
  503: { code: 'UNAVAILABLE', message: 'This is not available right now. Try again in a moment.' },
} as const;

export type PortalErrorStatus = keyof typeof BY_STATUS;
export const PORTAL_ERROR_STATUSES = Object.keys(BY_STATUS).map(Number) as PortalErrorStatus[];

export function portalError(status: PortalErrorStatus, message?: string, code?: string): ApiError {
  const known = BY_STATUS[status];
  return apiError({ code: code ?? known.code, message: message || known.message });
}

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** A failed answer with nothing but the error: `{ ok: false, error }`, never cached. */
export function portalErrorResponse(
  status: PortalErrorStatus,
  message?: string,
  extra: { readonly code?: string; readonly body?: Readonly<Record<string, unknown>> } = {},
): Response {
  return Response.json(
    { ok: false, ...extra.body, error: portalError(status, message, extra.code) },
    { status, headers: NO_STORE },
  );
}

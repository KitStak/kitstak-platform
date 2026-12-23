import { z } from 'zod';

/**
 * The one API error contract (MAINT-06). Every app answers a failed JSON request with
 *
 *   { "error": { "code", "message", "fields"?, "details"?, "requestId"?, "module"? } }
 *
 * and the matching HTTP status. An app may keep older keys next to `error` for clients that still
 * read them (CRM `ok: false`), but `error` itself always has this shape, so one reader works
 * against every app.
 *
 * - `code` is a stable machine word. Each app owns its list; clients decide what to do from the
 *   HTTP status through `apiErrorKind`, not from how an app spells a code.
 * - `message` is plain language and safe to show to the person.
 * - `fields` holds one message per form field, keyed by the field path joined with dots.
 * - `details` is extra data for a known code (CRM validation issues, a retry delay).
 * - `module` names the app a missing entitlement is for.
 */
export const apiErrorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string().min(1),
  fields: z.record(z.string(), z.string()).optional(),
  details: z.unknown().optional(),
  requestId: z.string().min(1).optional(),
  module: z.string().min(1).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** The response body. Keys next to `error` are allowed, `error` is checked strictly. */
export const apiErrorEnvelopeSchema = z.looseObject({ error: apiErrorSchema });
export type ApiErrorEnvelope = { readonly error: ApiError };

export const INTERNAL_API_ERROR: ApiError = {
  code: 'INTERNAL',
  message: 'Something went wrong on our side. Please try again.',
};

/** Builds the `error` object from the public parts of a failure. Nothing else is copied. */
export function apiError(failure: {
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly module?: string;
}): ApiError {
  const { code, message, fields, details, requestId, module } = failure;
  return {
    code,
    message,
    ...(fields && Object.keys(fields).length > 0 ? { fields: { ...fields } } : {}),
    ...(details === undefined ? {} : { details }),
    ...(requestId ? { requestId } : {}),
    ...(module ? { module } : {}),
  };
}

/** The response body for a failure. With no failure it is the generic internal error. */
export function apiErrorEnvelope(failure?: Parameters<typeof apiError>[0]): ApiErrorEnvelope {
  return { error: failure ? apiError(failure) : INTERNAL_API_ERROR };
}

/** What kind of failure a status is. Clients branch on this, the same way for every app. */
export const API_ERROR_KINDS = [
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'invalid',
  'plan',
  'rate_limited',
  'unavailable',
  'internal',
] as const;
export type ApiErrorKind = (typeof API_ERROR_KINDS)[number];

const KIND_BY_STATUS: Readonly<Record<number, ApiErrorKind>> = {
  400: 'invalid',
  401: 'unauthenticated',
  402: 'plan',
  403: 'forbidden',
  404: 'not_found',
  405: 'invalid',
  409: 'conflict',
  413: 'invalid',
  415: 'invalid',
  422: 'invalid',
  423: 'conflict',
  429: 'rate_limited',
  500: 'internal',
  503: 'unavailable',
};

/** The statuses an app may answer a failure with. */
export const API_ERROR_STATUSES: readonly number[] = Object.keys(KIND_BY_STATUS).map(Number);

export function apiErrorKind(status: number): ApiErrorKind {
  return KIND_BY_STATUS[status] ?? (status === 502 || status === 504 ? 'unavailable' : 'internal');
}

/** What the person or the client can do next. */
export type ApiErrorRecovery = 'sign_in' | 'fix_input' | 'reload' | 'change_plan' | 'retry_later' | 'none';

const RECOVERY: Readonly<Record<ApiErrorKind, ApiErrorRecovery>> = {
  unauthenticated: 'sign_in',
  forbidden: 'none',
  not_found: 'none',
  conflict: 'reload',
  invalid: 'fix_input',
  plan: 'change_plan',
  rate_limited: 'retry_later',
  unavailable: 'retry_later',
  internal: 'retry_later',
};

export function apiErrorRecovery(kind: ApiErrorKind): ApiErrorRecovery {
  return RECOVERY[kind];
}

export interface ReadApiError extends ApiError {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly recovery: ApiErrorRecovery;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first message of each field, from the older `fieldErrors` map of message lists. */
function firstMessages(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const fields: Record<string, string> = {};
  for (const [key, messages] of Object.entries(value)) {
    const first = Array.isArray(messages) ? messages.find((m) => typeof m === 'string') : messages;
    if (typeof first === 'string' && first) fields[key] = first;
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

const CODE_BY_KIND: Readonly<Record<ApiErrorKind, string>> = {
  unauthenticated: 'UNAUTHENTICATED',
  forbidden: 'FORBIDDEN',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  invalid: 'VALIDATION',
  plan: 'NOT_ENTITLED',
  rate_limited: 'RATE_LIMITED',
  unavailable: 'UNAVAILABLE',
  internal: 'INTERNAL',
};

/**
 * The sentence to show for a failed answer: the server's own when the body carries an error, else
 * the caller's `fallback`. For a request that does not go through an app's API client (a file, a
 * PDF, the launcher's answers).
 */
export function apiErrorSentence(status: number, body: unknown, fallback: string): string {
  return isRecord(body) && body.error ? readApiError(status, body).message : fallback;
}

/**
 * Reads a failed response body on the client, the same way for every app. A body that is not the
 * contract (a proxy's HTML page, an empty body) becomes a generic error for its status. The older
 * bodies with the message as a string in `error` (WMS with `code` and `fieldErrors` next to it,
 * Portal with nothing else) are still read, so a client deployed ahead of its server keeps working.
 */
export function readApiError(status: number, body: unknown): ReadApiError {
  const kind = apiErrorKind(status);
  const recovery = apiErrorRecovery(kind);
  const parsed = apiErrorEnvelopeSchema.safeParse(body);
  if (parsed.success) return { ...parsed.data.error, status, kind, recovery };
  if (isRecord(body) && typeof body.error === 'string' && body.error) {
    const fields = firstMessages(body.fieldErrors);
    return {
      code: typeof body.code === 'string' && body.code ? body.code : CODE_BY_KIND[kind],
      message: body.error,
      ...(fields ? { fields } : {}),
      ...(typeof body.requestId === 'string' && body.requestId ? { requestId: body.requestId } : {}),
      status,
      kind,
      recovery,
    };
  }
  return {
    code: status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL',
    message: status === 401 ? 'Sign in to KitStak to continue.' : INTERNAL_API_ERROR.message,
    status,
    kind,
    recovery,
  };
}

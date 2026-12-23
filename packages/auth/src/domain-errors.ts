/**
 * Typed domain errors for the KitStak apps. Domain functions throw them; server actions turn them
 * into an `ActionResult` failure (`server/actions/_action.ts`) and route handlers into the JSON
 * envelope (`server/http/api.ts`). Messages are plain language and safe to show to the user.
 *
 * Each app's `server/errors.ts` declares its own `DomainError` on `BaseDomainError`, with the codes
 * only it uses (Crew `plan.people_limit`, Projects `LOCKED`), so `instanceof` never mixes two apps'
 * errors, and takes its helpers from `domainErrorHelpers`.
 */

import { apiErrorEnvelope, type ApiErrorEnvelope } from '@kitstak/contracts/api-error';

/** The codes every app shares, with their HTTP status. */
export const BASE_ERROR_STATUS = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION: 422,
  NOT_ENTITLED: 402,
  /** The plan is view only: reads work, every change is refused (docs/billing/SPEC.md section 9.4). */
  'plan.read_only': 402,
  RATE_LIMITED: 429,
  INTERNAL: 500,
} as const;

export type BaseErrorCode = keyof typeof BASE_ERROR_STATUS;

export abstract class BaseDomainError<Code extends string> extends Error {
  readonly code: Code;
  readonly status: number;
  /** Field-level messages for forms (`{ name: 'Give the project a name.' }`). */
  readonly fields?: Readonly<Record<string, string>>;

  protected constructor(
    code: Code,
    status: Readonly<Record<Code, number>>,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status[code];
    this.fields = fields;
  }
}

/** The shared helpers, for an app's own error class. */
export function domainErrorHelpers<E>(
  make: (code: BaseErrorCode, message: string, fields?: Record<string, string>) => E,
) {
  return {
    notFound: (what = 'That item'): E =>
      make('NOT_FOUND', `${what} doesn't exist or you no longer have access to it.`),
    forbidden: (message = "You don't have permission to do that."): E => make('FORBIDDEN', message),
    conflict: (message: string): E => make('CONFLICT', message),
    invalid: (message: string, fields?: Record<string, string>): E => make('VALIDATION', message, fields),
  };
}

/** Select only public properties from a normalized app error. Legacy adapters
 * keep their own field formats and request metadata outside this projection. */
export function publicError<Code extends string>({
  code,
  message,
}: {
  readonly code: Code;
  readonly message: string;
}) {
  return { code, message };
}

/** Call after the app's own domain error check. Only expose safe fields. The body is the one API
 * error contract (`@kitstak/contracts/api-error`). */
export function apiErrorBody(error?: BaseDomainError<string>): ApiErrorEnvelope {
  if (!error) return apiErrorEnvelope();
  return apiErrorEnvelope({ ...publicError(error), fields: error.fields });
}

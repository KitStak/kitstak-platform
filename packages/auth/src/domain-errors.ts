/**
 * Typed domain errors for the KitStak apps. Domain functions throw them; server actions turn them
 * into an `ActionResult` failure (`server/actions/_action.ts`) and route handlers into the JSON
 * envelope (`server/http/api.ts`). Messages are plain language and safe to show to the user.
 *
 * Each app creates a separate error class and adds its own codes. The identity
 * check keeps another app's exceptions out of this app's public responses.
 */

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

/** One constructor per app, even if two apps use exactly the same status map. */
export function createDomainErrors<Code extends string>(
  status: Readonly<Record<BaseErrorCode | Code, number>>,
) {
  type AppCode = BaseErrorCode | Code;
  class DomainError extends BaseDomainError<AppCode> {
    constructor(code: AppCode, message: string, fields?: Record<string, string>) {
      super(code, status, message, fields);
    }
  }
  return {
    DomainError,
    ERROR_CODES: Object.keys(status) as AppCode[],
    isDomainError: (error: unknown): error is DomainError => error instanceof DomainError,
    ...domainErrorHelpers((code, message, fields) => new DomainError(code, message, fields)),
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

interface ValidationIssues {
  readonly issues: readonly {
    readonly path: readonly PropertyKey[];
    readonly message: string;
    readonly code?: string;
  }[];
}

/** Keep the wire order. Only CRM needs the optional issue code. */
export function validationIssues(error: ValidationIssues) {
  return error.issues.map(({ path, message, code }) => ({
    path: path.map(String).join('.'),
    message,
    ...(code === undefined ? {} : { code }),
  }));
}

/** WMS displays every issue, including multiple messages for a single field. */
export function validationMessages(error: ValidationIssues): Record<string, string[]> {
  const messages: Record<string, string[]> = Object.create(null);
  for (const { path, message } of validationIssues(error)) {
    (messages[path || '_'] ??= []).push(message);
  }
  return messages;
}

/** Keep the first message per input and discard parser metadata. */
export function zodFields(error: ValidationIssues): Record<string, string> {
  const fields: Record<string, string> = Object.create(null);
  for (const { path, message } of validationIssues(error)) {
    fields[path || 'form'] ??= message;
  }
  // React Flight requires plain objects. Spread creates own keys even for __proto__.
  return { ...fields };
}

/** Call after the app's own domain error check. Only expose safe fields. */
export function apiErrorBody(error?: BaseDomainError<string>) {
  if (!error)
    return { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } };
  return {
    error: { ...publicError(error), ...(error.fields ? { fields: error.fields } : {}) },
  };
}

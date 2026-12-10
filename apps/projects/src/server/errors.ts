/**
 * Typed domain errors. Domain functions throw these; server actions convert them to an
 * `ActionResult` failure (src/server/actions/_action.ts) and route handlers to a JSON envelope
 * (src/server/http/api.ts). Messages are plain language and safe to show to the user.
 *
 * The base class, the shared codes and the helpers come from `@kitstak/auth/domain-errors`.
 */
import { BASE_ERROR_STATUS, BaseDomainError, domainErrorHelpers } from '@kitstak/auth/domain-errors';

const STATUS = {
  ...BASE_ERROR_STATUS,
  /** A write that would change money on a closed day (docs/programs/SPEC.md 4.3.4). */
  LOCKED: 423,
} as const;
export const ERROR_CODES = Object.keys(STATUS) as (keyof typeof STATUS)[];
export type ErrorCode = (typeof ERROR_CODES)[number];

export class DomainError extends BaseDomainError<ErrorCode> {
  constructor(code: ErrorCode, message: string, fields?: Record<string, string>) {
    super(code, STATUS, message, fields);
  }
}

export const { notFound, forbidden, conflict, invalid } = domainErrorHelpers(
  (code, message, fields) => new DomainError(code, message, fields),
);

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

/** A write that would change money on a closed day (docs/programs/SPEC.md 4.3.4). */
export const locked = (message: string): DomainError => new DomainError('LOCKED', message);

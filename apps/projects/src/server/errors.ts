/**
 * Typed domain errors. Domain functions throw these; server actions convert them to an
 * `ActionResult` failure (src/server/actions/_action.ts) and route handlers to a JSON envelope
 * (src/server/http/api.ts). Messages are plain language and safe to show to the user.
 *
 * The base class, the shared codes and the helpers come from `@kitstak/auth/domain-errors`.
 */
import { BASE_ERROR_STATUS, createDomainErrors } from '@kitstak/auth/domain-errors';

const STATUS = {
  ...BASE_ERROR_STATUS,
  /** A write that would change money on a closed day (docs/programs/SPEC.md 4.3.4). */
  LOCKED: 423,
} as const;
export const { DomainError, ERROR_CODES, isDomainError, notFound, forbidden, conflict, invalid } =
  createDomainErrors(STATUS);
export type DomainError = InstanceType<typeof DomainError>;
export type ErrorCode = DomainError['code'];

/** A write that would change money on a closed day (docs/programs/SPEC.md 4.3.4). */
export const locked = (message: string): DomainError => new DomainError('LOCKED', message);

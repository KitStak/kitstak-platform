import { ERROR_CODES, isDomainError } from '@/server/errors';

/** Drizzle errors can contain SQL and customer data. Only log known failure categories. */
export function failureReason(error: unknown): string {
  if (isDomainError(error) && ERROR_CODES.includes(error.code)) return error.code;
  for (const cause of [error, error instanceof Error ? error.cause : null]) {
    if (!cause || typeof cause !== 'object' || !('code' in cause)) continue;
    switch (cause.code) {
      case '40P01':
        return 'deadlock';
      case '40001':
        return 'serialization_failure';
      case '23505':
        return 'conflict';
      case '23503':
        return 'missing_reference';
      case '57014':
      case 'ETIMEDOUT':
        return 'timeout';
      case 'ECONNRESET':
      case 'ECONNREFUSED':
        return 'connection_failed';
    }
  }
  return 'unexpected';
}

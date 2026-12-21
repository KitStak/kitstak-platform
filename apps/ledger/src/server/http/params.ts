import 'server-only';
import { queryParams } from '@kitstak/auth/query-params';
import { DomainError } from '@/server/errors';

export const { str, dateParam, uuidParam, intParam, oneOf, listOf, flag, rangeParams } = queryParams(
  (message, fields) => new DomainError('VALIDATION', message, fields),
);

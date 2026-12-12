/**
 * The Projects logger: `@kitstak/log` (ADR-024) with `app: 'projects'` on every record.
 *
 *   log.info('request', { route, orgId, userId, ms, status });
 *   log.error('handler failed', { route, err });
 *
 * Levels, redaction, error serialisation and the error reporter hook are documented in the package.
 */
import { createLogger, type Logger } from '@kitstak/log';

/** Process-wide logger. */
export const log: Logger = createLogger({ bound: { app: 'projects' } });

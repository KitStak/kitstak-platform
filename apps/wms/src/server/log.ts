/**
 * The WMS logger: `@kitstak/log` (ADR-024) with `app: 'wms'` on every record.
 *
 *   log.info("request", { route: "/api/orders", userId, ms: 12, status: 200 });
 *   log.error("handler failed", { route, err });
 *
 * Levels, redaction, error serialisation and the error reporter hook are documented in the package.
 */
import { createLogger, type Logger } from '@kitstak/log';

export {
  createLogger,
  sanitize,
  serializeError,
  setErrorReporter,
  requestIdFrom,
  LOG_LEVELS,
  type ErrorReporter,
  type LogFields,
  type LogLevel,
  type LogRecord,
  type LogSink,
  type Logger,
  type LoggerOptions,
  type SerializedError,
} from '@kitstak/log';

/** Process-wide logger. */
export const log: Logger = createLogger({ bound: { app: 'wms' } });

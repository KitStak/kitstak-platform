/**
 * @kitstak/log: structured JSON logging for every KitStak app (ADR-024). One JSON object per line.
 *
 *   export const log = createLogger({ bound: { app: 'pulse' } }); // once, in the app's server/log.ts
 *   log.info('request', { route: '/api/jobs', orgId, userId, requestId, ms: 12, status: 200 });
 *   log.error('handler failed', { route, err });
 *
 * - Levels: debug < info < warn < error. `LOG_LEVEL` sets the minimum (default `info`, `warn` under
 *   vitest so test output stays clean).
 * - Sensitive keys (password, token, secret, cookie, authorization, ...) are redacted recursively
 *   before writing.
 * - `err` and `error` values are serialised to `{ name, message, code?, cause?, stack? }`; the stack
 *   is only included outside production. Logs never reach the client.
 * - Lines go to standard output (debug, info) and standard error (warn, error) through `console`, so
 *   the package works in the Node and Edge runtimes. Vercel keeps them as runtime logs.
 * - `setErrorReporter` attaches one reporter that receives every error-level record carrying an
 *   `err` or `error` field, and every `reportError` call. None is attached by default: a log service
 *   or error tracker plugs in here later without touching the apps (ADR-024 defers paid services).
 */

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogFields = Readonly<Record<string, unknown>>;

export interface LogRecord {
  readonly ts: string;
  readonly level: LogLevel;
  readonly msg: string;
  readonly [key: string]: unknown;
}

export type LogSink = (level: LogLevel, line: string) => void;

const SENSITIVE_KEY_RE = /pass(word)?|secret|token|cookie|authorization|session|hash|csrf/i;
const REDACTED = '[redacted]';
const MAX_DEPTH = 6;

function levelRank(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && (LOG_LEVELS as readonly string[]).includes(value);
}

function env(name: string): string | undefined {
  return typeof process === 'undefined' ? undefined : process.env?.[name];
}

function defaultMinLevel(): LogLevel {
  const configured = env('LOG_LEVEL');
  if (isLogLevel(configured)) return configured;
  return env('VITEST') ? 'warn' : 'info';
}

export interface SerializedError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly stack?: string;
  /** The driver error behind a drizzle "Failed query" wrapper (Postgres message + SQLSTATE). */
  readonly cause?: { readonly message: string; readonly code?: string };
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const cause = (error as { cause?: unknown }).cause;
    const causeCode = cause instanceof Error ? (cause as { code?: unknown }).code : undefined;
    return {
      name: error.name,
      message: error.message,
      ...(typeof code === 'string' ? { code } : {}),
      ...(cause instanceof Error
        ? { cause: { message: cause.message, ...(typeof causeCode === 'string' ? { code: causeCode } : {}) } }
        : {}),
      ...(env('NODE_ENV') !== 'production' && error.stack ? { stack: error.stack } : {}),
    };
  }
  return { name: 'NonError', message: String(error) };
}

/** Deep-copies `value`, redacting sensitive keys and serialising errors. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return serializeError(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  const entries = Object.entries(value as Record<string, unknown>).map(([key, inner]) => {
    if (key === 'err' || key === 'error') return [key, sanitize(inner, depth + 1)] as const;
    return [key, SENSITIVE_KEY_RE.test(key) ? REDACTED : sanitize(inner, depth + 1)] as const;
  });
  return Object.fromEntries(entries);
}

const consoleSink: LogSink = (level, line) => {
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
};

/** Receives a sanitised error record. Called after the line is written; must not throw. */
export type ErrorReporter = (record: LogRecord) => void;

let reporter: ErrorReporter | null = null;

/** Attaches the one process-wide error reporter, or detaches it with `null`. */
export function setErrorReporter(next: ErrorReporter | null): void {
  reporter = next;
}

function report(record: LogRecord): void {
  if (!reporter) return;
  try {
    reporter(record);
  } catch {
    // A failing reporter must never break the request that logged the error.
  }
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logs `error` at error level and hands it to the reporter, whatever the minimum level. */
  reportError(error: unknown, fields?: LogFields & { readonly msg?: string }): void;
  /** Returns a logger that adds `bound` to every record. */
  child(bound: LogFields): Logger;
}

export interface LoggerOptions {
  readonly sink?: LogSink;
  readonly minLevel?: LogLevel;
  readonly bound?: LogFields;
  readonly now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const sink = options.sink ?? consoleSink;
  const bound = options.bound ?? {};
  const now = options.now ?? (() => new Date());

  const build = (level: LogLevel, msg: string, fields?: LogFields): LogRecord => {
    const payload = sanitize({ ...bound, ...(fields ?? {}) }) as Record<string, unknown>;
    return { ts: now().toISOString(), level, msg, ...payload };
  };

  const emit = (level: LogLevel, record: LogRecord): void => {
    try {
      sink(level, JSON.stringify(record));
    } catch {
      // A broken sink (closed stream, circular data) must never crash a request.
    }
  };

  const write = (level: LogLevel, msg: string, fields?: LogFields): void => {
    const minLevel = options.minLevel ?? defaultMinLevel();
    if (levelRank(level) < levelRank(minLevel)) return;
    const record = build(level, msg, fields);
    emit(level, record);
    if (level === 'error' && fields && ('err' in fields || 'error' in fields)) report(record);
  };

  return {
    debug: (msg, fields) => write('debug', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
    reportError: (error, fields) => {
      const { msg, ...rest } = fields ?? {};
      const record = build('error', typeof msg === 'string' ? msg : 'error reported', {
        ...rest,
        err: error,
      });
      emit('error', record);
      report(record);
    },
    child: (more) => createLogger({ ...options, bound: { ...bound, ...more } }),
  };
}

/** Reads the request id Vercel puts on every request, or a caller's `x-request-id`. */
export function requestIdFrom(headers: { get(name: string): string | null }): string | undefined {
  return headers.get('x-vercel-id') ?? headers.get('x-request-id') ?? undefined;
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  requestIdFrom,
  sanitize,
  serializeError,
  setErrorReporter,
  type LogLevel,
  type LogRecord,
} from './index';

function capture(minLevel: LogLevel = 'debug') {
  const lines: { level: LogLevel; record: Record<string, unknown> }[] = [];
  const logger = createLogger({
    sink: (level, line) => lines.push({ level, record: JSON.parse(line) as Record<string, unknown> }),
    minLevel,
    now: () => new Date(0),
  });
  return { lines, logger };
}

afterEach(() => {
  setErrorReporter(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('createLogger', () => {
  it('writes one JSON record per call with the bound and given fields', () => {
    const { lines, logger } = capture();
    logger.child({ app: 'pulse' }).child({ route: '/api/jobs' }).info('request', { orgId: 'o1', ms: 3 });
    expect(lines).toEqual([
      {
        level: 'info',
        record: {
          ts: '1970-01-01T00:00:00.000Z',
          level: 'info',
          msg: 'request',
          app: 'pulse',
          route: '/api/jobs',
          orgId: 'o1',
          ms: 3,
        },
      },
    ]);
  });

  it('drops records below the minimum level', () => {
    const { lines, logger } = capture('warn');
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    expect(lines.map((l) => l.record.msg)).toEqual(['c', 'd']);
  });

  it('reads LOG_LEVEL when no minimum is given', () => {
    vi.stubEnv('LOG_LEVEL', 'error');
    const lines: string[] = [];
    const logger = createLogger({ sink: (_level, line) => lines.push(line) });
    logger.warn('hidden');
    logger.error('shown');
    expect(lines).toHaveLength(1);
  });

  it('redacts sensitive keys at any depth', () => {
    const { lines, logger } = capture();
    logger.info('x', { password: 'p', nested: { apiToken: 't', ok: 1 }, list: [{ cookie: 'c' }] });
    expect(lines[0]?.record).toMatchObject({
      password: '[redacted]',
      nested: { apiToken: '[redacted]', ok: 1 },
      list: [{ cookie: '[redacted]' }],
    });
  });

  it('never throws when the sink throws', () => {
    const logger = createLogger({
      sink: () => {
        throw new Error('closed');
      },
      minLevel: 'debug',
    });
    expect(() => logger.error('boom', { err: new Error('x') })).not.toThrow();
  });

  it('writes debug and info to standard output and warn and error to standard error by default', () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = createLogger({ minLevel: 'debug' });
    logger.info('a');
    logger.warn('b');
    logger.error('c');
    expect(out).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({ level: 'info', msg: 'a' });
  });
});

describe('serializeError', () => {
  it('keeps the name, message, code and the driver cause', () => {
    const cause = Object.assign(new Error('duplicate key'), { code: '23505' });
    const error = Object.assign(new Error('Failed query', { cause }), { code: 'X1' });
    expect(serializeError(error)).toMatchObject({
      name: 'Error',
      message: 'Failed query',
      code: 'X1',
      cause: { message: 'duplicate key', code: '23505' },
    });
  });

  it('leaves the stack out in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(serializeError(new Error('x')).stack).toBeUndefined();
  });

  it('handles values that are not errors', () => {
    expect(serializeError('plain')).toEqual({ name: 'NonError', message: 'plain' });
    expect(sanitize({ error: 'token expired', err: new TypeError('t') })).toMatchObject({
      error: 'token expired',
      err: { name: 'TypeError', message: 't' },
    });
  });
});

describe('error reporter', () => {
  it('receives error records that carry an error, and nothing else', () => {
    const seen: LogRecord[] = [];
    setErrorReporter((record) => seen.push(record));
    const { logger } = capture();
    logger.info('fine', { err: new Error('not an error level') });
    logger.error('no error field', { status: 500 });
    logger.error('request failed', { route: '/r', err: new Error('bad'), token: 't' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      msg: 'request failed',
      route: '/r',
      token: '[redacted]',
      err: { message: 'bad' },
    });
  });

  it('reports an error bound through child() too', () => {
    const seen: LogRecord[] = [];
    setErrorReporter((record) => seen.push(record));
    const { logger } = capture();
    logger.child({ err: new Error('bound') }).error('operation failed');
    logger.child({ error: 'plain text' }).warn('not error level');
    expect(seen.map((r) => r.msg)).toEqual(['operation failed']);
    expect(seen[0]).toMatchObject({ err: { message: 'bound' } });
  });

  it('gets reportError calls even below the minimum level', () => {
    const seen: LogRecord[] = [];
    setErrorReporter((record) => seen.push(record));
    const { lines, logger } = capture('error');
    logger.child({ app: 'crm' }).reportError(new Error('cron failed'), { msg: 'cron', job: 'digest' });
    logger.reportError('odd');
    expect(lines).toHaveLength(2);
    expect(seen.map((r) => r.msg)).toEqual(['cron', 'error reported']);
    expect(seen[0]).toMatchObject({ app: 'crm', job: 'digest', err: { message: 'cron failed' } });
  });

  it('swallows a failing reporter and can be detached', () => {
    const reporter = vi.fn(() => {
      throw new Error('service down');
    });
    setErrorReporter(reporter);
    const { logger } = capture();
    expect(() => logger.reportError(new Error('x'))).not.toThrow();
    setErrorReporter(null);
    logger.reportError(new Error('y'));
    expect(reporter).toHaveBeenCalledTimes(1);
  });
});

describe('requestIdFrom', () => {
  it('prefers the Vercel request id, then x-request-id', () => {
    expect(requestIdFrom(new Headers({ 'x-vercel-id': 'iad1::abc', 'x-request-id': 'r1' }))).toBe(
      'iad1::abc',
    );
    expect(requestIdFrom(new Headers({ 'x-request-id': 'r1' }))).toBe('r1');
    expect(requestIdFrom(new Headers())).toBeUndefined();
  });
});

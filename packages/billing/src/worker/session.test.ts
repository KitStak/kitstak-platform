import { it, expect, vi } from 'vitest';
import type pg from 'pg';
import { EventEmitter } from 'node:events';
import { stripeWorkerFetch, withProviderDeadline, workerConfig, workerSessions } from './session';

const target = '@fixture.invalid:5432/postgres';
const env = {
  BILLING_CONSUMER: 'worker',
  NODE_ENV: 'production',
  RESEND_API_KEY: 'synthetic-only',
  EMAIL_FROM: 'fixture@example.invalid',
  BILLING_DISPATCH_DATABASE_URL: 'postgres://kitstak_billing_dispatch.fixture:synthetic' + target,
  BILLING_SCOPED_DATABASE_URL: 'postgres://kitstak_portal.fixture:synthetic' + target,
  BILLING_DATABASE_CA_FILE: 'fixture-only',
  BILLING_PORTAL_ORIGIN: 'https://portal.invalid',
} as NodeJS.ProcessEnv;
it('allows a held worker without a mail credential while retaining its other requirements', () => {
  const held = { ...env, KITSTAK_MAIL_HOLD: '1', RESEND_API_KEY: undefined };
  expect(workerConfig(held).portalUrl).toBe('https://portal.invalid');
  expect(() => workerConfig({ ...held, BILLING_DATABASE_CA_FILE: undefined })).toThrow('Incomplete');
});
it('rejects missing delivery configuration and non-production outboxes', () => {
  for (const change of [
    { NODE_ENV: undefined },
    { NODE_ENV: 'test' },
    { EMAIL_PROVIDER: 'outbox' },
    { EMAIL_PROVIDER: 'none' },
    { RESEND_API_KEY: undefined },
    { EMAIL_FROM: ' ' },
  ])
    expect(() => workerConfig({ ...env, ...change })).toThrow('production Resend');
});
it('requires dedicated authority and matching session targets', () => {
  expect(workerConfig(env).portalUrl).toBe('https://portal.invalid');
  expect(() => workerConfig({ ...env, BILLING_CONSUMER: 'legacy' })).toThrow('cutover');
  for (const change of [
    { BILLING_DISPATCH_DATABASE_URL: undefined, DATABASE_URL: env.BILLING_SCOPED_DATABASE_URL },
    { BILLING_DISPATCH_DATABASE_URL: env.BILLING_SCOPED_DATABASE_URL },
    { BILLING_DISPATCH_DATABASE_URL: env.BILLING_DISPATCH_DATABASE_URL + '?sslmode=disable' },
    { BILLING_SCOPED_DATABASE_URL: env.BILLING_SCOPED_DATABASE_URL!.replace('5432', '6543') },
    {
      BILLING_SCOPED_DATABASE_URL: env.BILLING_SCOPED_DATABASE_URL!.replace('portal.fixture', 'portal.other'),
    },
    {
      BILLING_SCOPED_DATABASE_URL: env.BILLING_SCOPED_DATABASE_URL!.replace(
        'fixture.invalid',
        'other.invalid',
      ),
    },
    { BILLING_PORTAL_ORIGIN: 'http://portal.invalid' },
    { BILLING_DATABASE_CA_FILE: '' },
  ])
    expect(() => workerConfig({ ...env, ...change })).toThrow();
});
it('refuses a competing tick and releases locks on every exit', async () => {
  for (const ready of [false, true]) {
    const query = vi.fn(async () => ({ rows: [{ ready, pid: 41 }] }));
    const release = vi.fn();
    const use = workerSessions({
      connect: async () => Object.assign(new EventEmitter(), { query, release }),
    } as unknown as pg.Pool);
    const work = vi.fn(async () => {
      throw Error('fixture');
    });
    await expect(use(true, work)).rejects.toThrow();
    expect(work).toHaveBeenCalledTimes(ready ? 1 : 0);
    expect(query).toHaveBeenLastCalledWith('select pg_advisory_unlock_all()');
    expect(release).toHaveBeenCalledWith(true);
  }
});

it('checks the original backend and held locks before dispatch', async () => {
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('pg_locks')) {
      expect(values).toEqual([41, true]);
      return { rows: [{ ready: false }] };
    }
    return { rows: [{ ready: true, pid: 41 }] };
  });
  const release = vi.fn();
  const run = vi.fn(async () => true);
  const client = Object.assign(new EventEmitter(), { query, release });
  await expect(
    workerSessions({ connect: async () => client } as unknown as pg.Pool)(true, run),
  ).rejects.toThrow('disconnected');
  expect(run).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledWith(true);
});

it.each(['error', 'end', 'shutdown', 'deadline'])(
  'aborts an in-flight provider call on %s and refuses subsequent sends',
  async (mode) => {
    const client = Object.assign(new EventEmitter(), {
      query: vi.fn(async () => ({ rows: [{ pid: 41, ready: true }] })),
      release: vi.fn(),
    });
    const stop = new AbortController();
    const use = workerSessions({ connect: async () => client } as unknown as pg.Pool, stop.signal);
    const transport = vi.fn(
      async (_url: unknown, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(Error('interrupted')), { once: true });
          if (mode === 'shutdown') stop.abort();
          else if (mode !== 'deadline') client.emit(mode, Error('transport lost'));
        }),
    );
    vi.stubGlobal('fetch', transport);
    try {
      const url = 'https://example.invalid/';
      await expect(stripeWorkerFetch(url)).rejects.toThrow('Missing billing session');
      const operation = use(false, (db) =>
        withProviderDeadline(db, mode === 'deadline' ? 50 : 5000, async () => {
          await expect(stripeWorkerFetch(url)).rejects.toThrow('interrupted');
          await expect(stripeWorkerFetch(url)).rejects.toThrow();
          return 'refused';
        }),
      );
      if (mode === 'deadline') expect(await operation).toBe('refused');
      else await expect(operation).rejects.toThrow();
      expect(transport).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledWith(true);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

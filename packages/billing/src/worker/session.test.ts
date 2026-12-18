import { it, expect, vi } from 'vitest';
import type pg from 'pg';
import { workerConfig, workerSessions } from './session';

const target = '@fixture.invalid:5432/postgres';
const env = {
  NODE_ENV: 'production',
  RESEND_API_KEY: 'synthetic-only',
  EMAIL_FROM: 'fixture@example.invalid',
  BILLING_DISPATCH_DATABASE_URL: 'postgres://kitstak_billing_dispatch.fixture:synthetic' + target,
  BILLING_SCOPED_DATABASE_URL: 'postgres://kitstak_portal.fixture:synthetic' + target,
  BILLING_DATABASE_CA_FILE: 'fixture-only',
  BILLING_PORTAL_ORIGIN: 'https://portal.invalid',
} as NodeJS.ProcessEnv;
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
    const query = vi.fn(async () => ({ rows: [{ ready }] }));
    const release = vi.fn();
    const use = workerSessions({ connect: async () => ({ query, release }) } as unknown as pg.Pool);
    const work = vi.fn(async () => {
      throw Error('fixture');
    });
    await expect(use(true, work)).rejects.toThrow();
    expect(work).toHaveBeenCalledTimes(ready ? 1 : 0);
    expect(query).toHaveBeenLastCalledWith('select pg_advisory_unlock_all()');
    expect(release).toHaveBeenCalledWith(true);
  }
});

/**
 * Signing in on a Vercel preview (docs/DEPLOYMENT.md, "Signing in on a preview"): the Ledger env
 * loader must apply `withVercelPreviewOrigins`, so a preview signs in on its own host.
 */
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

/** What deploy/push-env.mjs gives every target: the production addresses and cookie domain. */
const pushed: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'https://ledger.kitstak.app',
  NEXT_PUBLIC_APP_URL: 'https://ledger.kitstak.app',
  TRUSTED_ORIGINS: 'https://crm.kitstak.app,https://wms.kitstak.app',
  AUTH_COOKIE_DOMAIN: '.kitstak.app',
};

/** What Vercel adds on a deployment. */
const vercel = {
  VERCEL: '1',
  VERCEL_URL: 'ledger-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'ledger-git-some-branch-kitstakllc.vercel.app',
};

describe('Ledger sign in settings', () => {
  it('on a Vercel preview: the branch address, its own hosts trusted, no cookie domain', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'preview' });
    expect(env.BETTER_AUTH_URL).toBe('https://ledger-git-some-branch-kitstakllc.vercel.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://ledger-git-some-branch-kitstakllc.vercel.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBeUndefined();
    expect(env.TRUSTED_ORIGINS).toEqual([
      'https://crm.kitstak.app',
      'https://wms.kitstak.app',
      'https://ledger-git-some-branch-kitstakllc.vercel.app',
      'https://ledger-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('on a Vercel production deployment: unchanged', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'production' });
    expect(env.BETTER_AUTH_URL).toBe('https://ledger.kitstak.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://ledger.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });

  it('in local development (no Vercel variables): unchanged', () => {
    const env = loadEnv(pushed);
    expect(env.BETTER_AUTH_URL).toBe('https://ledger.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });
});

describe('Initial book configuration', () => {
  it('validates explicit currency and time zone before use', () => {
    const options = { LEDGER_DEFAULT_TIMEZONE: 'Asia/Tokyo', LEDGER_DEFAULT_CURRENCY: 'CAD' };
    expect(loadEnv({ ...pushed, ...options })).toMatchObject(options);
    expect(() => loadEnv({ ...pushed, LEDGER_DEFAULT_TIMEZONE: 'not/a-zone' })).toThrow(
      /LEDGER_DEFAULT_TIMEZONE/,
    );
    expect(() => loadEnv({ ...pushed, LEDGER_DEFAULT_CURRENCY: '$' })).toThrow(/LEDGER_DEFAULT_CURRENCY/);
  });
});

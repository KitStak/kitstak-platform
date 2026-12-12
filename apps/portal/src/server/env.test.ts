/**
 * Signing in on a Vercel preview (docs/DEPLOYMENT.md, "Signing in on a preview"): the Portal env
 * loader must apply `withVercelPreviewOrigins`, so a preview signs in on its own host.
 */
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

/** What deploy/push-env.mjs gives every target: the production addresses and cookie domain. */
const pushed: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'https://kitstak.app',
  NEXT_PUBLIC_APP_URL: 'https://kitstak.app',
  TRUSTED_ORIGINS: 'https://crm.kitstak.app,https://wms.kitstak.app',
  AUTH_COOKIE_DOMAIN: '.kitstak.app',
};

/** What Vercel adds on a deployment. */
const vercel = {
  VERCEL: '1',
  VERCEL_URL: 'portal-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'portal-git-some-branch-kitstakllc.vercel.app',
};

describe('Portal sign in settings', () => {
  it('on a Vercel preview: the branch address, its own hosts trusted, no cookie domain', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'preview' });
    expect(env.BETTER_AUTH_URL).toBe('https://portal-git-some-branch-kitstakllc.vercel.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://portal-git-some-branch-kitstakllc.vercel.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBeUndefined();
    expect(env.TRUSTED_ORIGINS).toEqual([
      'https://crm.kitstak.app',
      'https://wms.kitstak.app',
      'https://portal-git-some-branch-kitstakllc.vercel.app',
      'https://portal-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('on a Vercel production deployment: unchanged', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'production' });
    expect(env.BETTER_AUTH_URL).toBe('https://kitstak.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });

  it('in local development (no Vercel variables): unchanged', () => {
    const env = loadEnv(pushed);
    expect(env.BETTER_AUTH_URL).toBe('https://kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });
});

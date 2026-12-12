/**
 * Signing in on a Vercel preview (docs/DEPLOYMENT.md, "Signing in on a preview"): the Projects env
 * loader must apply `withVercelPreviewOrigins`, so a preview signs in on its own host.
 */
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

/** What deploy/push-env.mjs gives every target: the production addresses and cookie domain. */
const pushed: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'https://projects.kitstak.app',
  NEXT_PUBLIC_APP_URL: 'https://projects.kitstak.app',
  TRUSTED_ORIGINS: 'https://crm.kitstak.app,https://wms.kitstak.app',
  AUTH_COOKIE_DOMAIN: '.kitstak.app',
};

/** What Vercel adds on a deployment. */
const vercel = {
  VERCEL: '1',
  VERCEL_URL: 'projects-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'projects-git-some-branch-kitstakllc.vercel.app',
};

describe('Projects sign in settings', () => {
  it('on a Vercel preview: the branch address, its own hosts trusted, no cookie domain', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'preview' });
    expect(env.BETTER_AUTH_URL).toBe('https://projects-git-some-branch-kitstakllc.vercel.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://projects-git-some-branch-kitstakllc.vercel.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBeUndefined();
    expect(env.TRUSTED_ORIGINS).toEqual([
      'https://crm.kitstak.app',
      'https://wms.kitstak.app',
      'https://projects-git-some-branch-kitstakllc.vercel.app',
      'https://projects-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('on a Vercel production deployment: unchanged', () => {
    const env = loadEnv({ ...pushed, ...vercel, VERCEL_ENV: 'production' });
    expect(env.BETTER_AUTH_URL).toBe('https://projects.kitstak.app');
    expect(env.NEXT_PUBLIC_APP_URL).toBe('https://projects.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });

  it('in local development (no Vercel variables): unchanged', () => {
    const env = loadEnv(pushed);
    expect(env.BETTER_AUTH_URL).toBe('https://projects.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(env.TRUSTED_ORIGINS).toEqual(['https://crm.kitstak.app', 'https://wms.kitstak.app']);
  });
});

/**
 * Signing in on a Vercel preview (docs/DEPLOYMENT.md, "Signing in on a preview"). The WMS reads its
 * sign in settings straight from `process.env`, so it applies `withVercelPreviewOrigins` itself.
 */
import { describe, expect, it } from 'vitest';
import { authEnv, trustedOrigins } from '@/server/auth/auth';

const pushed: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  BETTER_AUTH_URL: 'https://wms.kitstak.app',
  TRUSTED_ORIGINS: 'https://kitstak.app,https://crm.kitstak.app',
  AUTH_COOKIE_DOMAIN: '.kitstak.app',
  VERCEL: '1',
  VERCEL_URL: 'wms-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'wms-git-some-branch-kitstakllc.vercel.app',
};

describe('WMS sign in settings on a Vercel preview', () => {
  it('signs in on the preview host with no cookie domain', () => {
    const env = authEnv({ ...pushed, VERCEL_ENV: 'preview' });
    expect(env.BETTER_AUTH_URL).toBe('https://wms-git-some-branch-kitstakllc.vercel.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBeUndefined();
    expect(trustedOrigins({ ...pushed, VERCEL_ENV: 'preview' })).toEqual([
      'https://wms-git-some-branch-kitstakllc.vercel.app',
      'https://kitstak.app',
      'https://crm.kitstak.app',
      'https://wms-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('keeps the production settings on a production deployment', () => {
    const env = authEnv({ ...pushed, VERCEL_ENV: 'production' });
    expect(env.BETTER_AUTH_URL).toBe('https://wms.kitstak.app');
    expect(env.AUTH_COOKIE_DOMAIN).toBe('.kitstak.app');
    expect(trustedOrigins({ ...pushed, VERCEL_ENV: 'production' })).toEqual([
      'https://wms.kitstak.app',
      'https://kitstak.app',
      'https://crm.kitstak.app',
    ]);
  });

  it('keeps the settings in local development (no Vercel variables)', () => {
    const local: NodeJS.ProcessEnv = {
      NODE_ENV: 'development',
      BETTER_AUTH_URL: 'http://localhost:3000',
      TRUSTED_ORIGINS: 'http://localhost:3300',
    };
    expect(authEnv(local)).toBe(local);
    expect(trustedOrigins(local)).toEqual(['http://localhost:3000', 'http://localhost:3300']);
  });
});

/**
 * The WMS front door on a Vercel preview (docs/DEPLOYMENT.md, "Signing in on a preview"):
 * `frontDoorRedirectFor` reads the WMS address from `process.env` through
 * `withVercelPreviewOrigins`, so a preview keeps its own sign in page instead of going to the
 * production Portal. Production and local development still go to the Portal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/server/api/db', () => ({ getPlatformDb: async () => ({}) }));
const { ssoPublicStatus } = vi.hoisted(() => ({
  ssoPublicStatus: vi.fn(async () => ({ enabled: false })),
}));
vi.mock('@/server/repositories/apps-sso', () => ({ ssoPublicStatus }));

const { frontDoorRedirectFor } = await import('@/server/http/front-door');

const pushed = {
  NEXT_PUBLIC_PORTAL_URL: 'https://kitstak.app',
  BETTER_AUTH_URL: 'https://wms.kitstak.app',
  NEXT_PUBLIC_APP_URL: 'https://wms.kitstak.app',
  VERCEL: '1',
  VERCEL_URL: 'wms-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'wms-git-some-branch-kitstakllc.vercel.app',
};

function stub(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

/** A signed out document request for `path`. */
async function door(path: string): Promise<string | null> {
  const url = new URL(path, 'https://example.invalid');
  return await frontDoorRedirectFor(url.pathname, url.searchParams, new Headers(), false);
}

describe('WMS front door', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    ssoPublicStatus.mockReset();
  });

  it.each(['kitstak_wms', 'kitstak_wms.preview'])(
    'skips warehouse settings before a verified workspace for %s',
    async (login) => {
      stub({ ...pushed, VERCEL_ENV: 'production', DATABASE_URL: `postgres://${login}@db.invalid/wms` });
      expect(await door('/login?next=/orders')).toBe(
        'https://kitstak.app/login?next=https%3A%2F%2Fwms.kitstak.app%2Forders',
      );
      expect(await door('/login?local=1')).toBeNull();
      expect(await door('/login?from=portal')).toBeNull();
      expect(await door('/login?sso_error=failed')).toBeNull();
      expect(ssoPublicStatus).not.toHaveBeenCalled();
    },
  );

  it('keeps the local sign-in page for an SSO-enabled single warehouse', async () => {
    stub({ ...pushed, VERCEL_ENV: 'production', DATABASE_URL: 'postgres://legacy@db.invalid/wms' });
    ssoPublicStatus.mockResolvedValueOnce({ enabled: true });
    expect(await door('/login')).toBeNull();
    expect(ssoPublicStatus).toHaveBeenCalledOnce();
  });

  it('on a Vercel preview: shows the WMS sign in page, never the production Portal', async () => {
    stub({ ...pushed, VERCEL_ENV: 'preview' });
    expect(await door('/login?next=/orders')).toBeNull();
    expect(await door('/forgot-password')).toBeNull();
  });

  it('on a Vercel production deployment: sends a signed out visit to the Portal', async () => {
    stub({ ...pushed, VERCEL_ENV: 'production' });
    expect(await door('/login?next=/orders')).toBe(
      'https://kitstak.app/login?next=https%3A%2F%2Fwms.kitstak.app%2Forders',
    );
    expect(await door('/forgot-password')).toBe('https://kitstak.app/forgot-password');
  });

  it('in local development (no Vercel variables): sends a signed out visit to the local Portal', async () => {
    stub({
      NEXT_PUBLIC_PORTAL_URL: 'http://localhost:3300',
      BETTER_AUTH_URL: 'http://localhost:3000',
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      VERCEL_URL: undefined,
      VERCEL_BRANCH_URL: undefined,
    });
    expect(await door('/login')).toBe('http://localhost:3300/login?next=http%3A%2F%2Flocalhost%3A3000%2F');
  });
});

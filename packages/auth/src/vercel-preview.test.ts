import { describe, expect, it } from 'vitest';
import { portalForgotPasswordUrl, portalSignInUrl } from './front-door';
import {
  assertPreviewPool,
  vercelPreviewOrigins,
  withVercelPreviewOrigins,
  type VercelPreviewSource,
} from './vercel-preview';

/** What push-env.mjs gives a CRM preview, plus what Vercel sets on a preview deployment. */
const crmPreview = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_URL: 'crm-a1b2c3d4e-kitstakllc.vercel.app',
  VERCEL_BRANCH_URL: 'crm-git-mike-f127-crm-kitstakllc.vercel.app',
  BETTER_AUTH_URL: 'https://crm.kitstak.app',
  NEXT_PUBLIC_APP_URL: 'https://crm.kitstak.app',
  TRUSTED_ORIGINS: 'https://kitstak.app,https://wms.kitstak.app',
  AUTH_COOKIE_DOMAIN: '.kitstak.app',
  DATABASE_URL: 'postgres://x:y@host:5432/db',
};

it('keeps the release branch isolated for every service', () => {
  const release = { ...crmPreview, VERCEL_GIT_COMMIT_REF: 'codex/isolated-release-workers' };
  for (const app of ['crm', 'portal', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const) {
    const uri = `postgresql://kitstak_${app}.dhwlwxnqvqxmeaggjogy@aws-0-us-west-1.pooler.supabase.com:6543/postgres?sslmode=verify-full`;
    expect(() => assertPreviewPool(release, uri, app)).not.toThrow();
    expect(() => assertPreviewPool(release, uri + '&uselibpqcompat=true', app)).not.toThrow();
    expect(() => assertPreviewPool(crmPreview, uri, app)).toThrow('isolated Preview');
    for (const bad of [
      uri.replace('dhwlwxnqvqxmeaggjogy', 'umnaggtdhbchktjuqwef'),
      uri.replace('dhwlwxnqvqxmeaggjogy', 'uvrcwgyzbtcujcbdwjom'),
      uri.replace('aws-0', 'aws-1'),
      uri.replace('6543', '5432'),
      uri.replace('verify-full', 'disable'),
      uri.replace('kitstak_', 'other_'),
      uri + '&host=other',
    ])
      expect(() => assertPreviewPool(release, bad, app)).toThrow('isolated Preview');
  }
});

it('accepts the normalized CRM pool fallback without permitting connection overrides', () => {
  const pool =
    'postgresql://kitstak_crm.umnaggtdhbchktjuqwef@aws-1-us-west-1.pooler.supabase.com:6543/postgres';
  const normalized = pool + '?sslmode=require&uselibpqcompat=true';
  expect(() => assertPreviewPool(crmPreview, normalized, 'crm')).not.toThrow();
  for (const invalid of [
    pool.replace('kitstak_crm', 'postgres'),
    pool.replace('kitstak_crm', 'kitstak_ledger'),
    pool + '?uselibpqcompat=true',
    normalized + '&host=elsewhere',
    normalized + '&uselibpqcompat=false',
    normalized + '&user=other',
  ]) {
    expect(() => assertPreviewPool(crmPreview, invalid, 'crm')).toThrow('isolated Preview');
  }
});

describe('vercelPreviewOrigins', () => {
  it('gives the branch address first, then the deployment address', () => {
    expect(vercelPreviewOrigins(crmPreview)).toEqual([
      'https://crm-git-mike-f127-crm-kitstakllc.vercel.app',
      'https://crm-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });

  it('is null in production, in local development, in CI and outside Vercel', () => {
    expect(vercelPreviewOrigins({ ...crmPreview, VERCEL_ENV: 'production' })).toBeNull();
    expect(vercelPreviewOrigins({ ...crmPreview, VERCEL_ENV: 'development' })).toBeNull();
    expect(vercelPreviewOrigins({ ...crmPreview, VERCEL: undefined })).toBeNull();
    expect(vercelPreviewOrigins({ ...crmPreview, VERCEL_ENV: undefined })).toBeNull();
    expect(vercelPreviewOrigins({})).toBeNull();
  });

  it('only takes hosts shaped like a Vercel deployment address', () => {
    const odd = {
      ...crmPreview,
      VERCEL_BRANCH_URL: 'crm.kitstak.app',
      VERCEL_URL: 'evil.example.com/.vercel.app',
    };
    expect(vercelPreviewOrigins(odd)).toBeNull();
    expect(
      vercelPreviewOrigins({ ...crmPreview, VERCEL_URL: 'a.b.vercel.app', VERCEL_BRANCH_URL: '' }),
    ).toBeNull();
    expect(
      vercelPreviewOrigins({ ...crmPreview, VERCEL_URL: 'https://x.vercel.app', VERCEL_BRANCH_URL: '' }),
    ).toBeNull();
    expect(
      vercelPreviewOrigins({ ...crmPreview, VERCEL_URL: 'x.vercel.app:8443', VERCEL_BRANCH_URL: '' }),
    ).toBeNull();
  });

  it('uses the deployment address alone when there is no branch address', () => {
    expect(vercelPreviewOrigins({ ...crmPreview, VERCEL_BRANCH_URL: undefined })).toEqual([
      'https://crm-a1b2c3d4e-kitstakllc.vercel.app',
    ]);
  });
});

describe('withVercelPreviewOrigins', () => {
  it("makes a preview's sign in its own: own address, own hosts trusted, no cookie domain", () => {
    const out = withVercelPreviewOrigins(crmPreview);
    expect(out.BETTER_AUTH_URL).toBe('https://crm-git-mike-f127-crm-kitstakllc.vercel.app');
    expect(out.NEXT_PUBLIC_APP_URL).toBe('https://crm-git-mike-f127-crm-kitstakllc.vercel.app');
    expect(out.TRUSTED_ORIGINS).toBe(
      'https://kitstak.app,https://wms.kitstak.app,https://crm-git-mike-f127-crm-kitstakllc.vercel.app,https://crm-a1b2c3d4e-kitstakllc.vercel.app',
    );
    expect('AUTH_COOKIE_DOMAIN' in out).toBe(false);
    expect(out.DATABASE_URL).toBe(crmPreview.DATABASE_URL);
  });

  it('leaves production untouched (the same object)', () => {
    const production = { ...crmPreview, VERCEL_ENV: 'production' };
    expect(withVercelPreviewOrigins(production)).toBe(production);
  });

  it('leaves local development untouched', () => {
    const local = { BETTER_AUTH_URL: 'http://localhost:3100', TRUSTED_ORIGINS: 'http://localhost:3300' };
    expect(withVercelPreviewOrigins(local)).toBe(local);
  });

  it('gives the same answer when applied twice', () => {
    const once = withVercelPreviewOrigins(crmPreview);
    expect(withVercelPreviewOrigins(once)).toEqual(once);
  });

  it('works with no TRUSTED_ORIGINS at all', () => {
    const rest: VercelPreviewSource = { ...crmPreview, TRUSTED_ORIGINS: undefined };
    expect(withVercelPreviewOrigins(rest).TRUSTED_ORIGINS).toBe(
      'https://crm-git-mike-f127-crm-kitstakllc.vercel.app,https://crm-a1b2c3d4e-kitstakllc.vercel.app',
    );
  });

  it('does not change the object it was given', () => {
    const copy = { ...crmPreview };
    withVercelPreviewOrigins(copy);
    expect(copy).toEqual(crmPreview);
  });
});

describe('the front door on a preview', () => {
  const previewApp = 'https://crm-git-mike-f127-crm-kitstakllc.vercel.app';

  it('keeps a preview on its own sign in form: the Portal session can never reach it', () => {
    expect(
      portalSignInUrl({ portalUrl: 'https://kitstak.app', appUrl: previewApp, next: '/deals' }),
    ).toBeNull();
    expect(
      portalSignInUrl({
        portalUrl: 'https://portal-git-mike-f127-crm-kitstakllc.vercel.app',
        appUrl: previewApp,
      }),
    ).toBeNull();
    expect(portalForgotPasswordUrl('https://kitstak.app', previewApp)).toBeNull();
  });

  it('never sends production to a Portal on a vercel.app host either', () => {
    expect(
      portalSignInUrl({
        portalUrl: 'https://portal-kitstakllc.vercel.app',
        appUrl: 'https://crm.kitstak.app',
      }),
    ).toBeNull();
  });

  it('still sends production and local development to the Portal', () => {
    expect(
      portalSignInUrl({
        portalUrl: 'https://kitstak.app',
        appUrl: 'https://crm.kitstak.app',
        next: '/deals',
      }),
    ).toBe('https://kitstak.app/login?next=https%3A%2F%2Fcrm.kitstak.app%2Fdeals');
    expect(portalSignInUrl({ portalUrl: 'http://localhost:3300', appUrl: 'http://localhost:3100' })).toBe(
      'http://localhost:3300/login?next=http%3A%2F%2Flocalhost%3A3100%2F',
    );
    expect(portalForgotPasswordUrl('https://kitstak.app', 'https://crm.kitstak.app')).toBe(
      'https://kitstak.app/forgot-password',
    );
  });

  it('a CRM preview with the pushed production values stays on its own form end to end', () => {
    const env = withVercelPreviewOrigins(crmPreview);
    expect(
      portalSignInUrl({ portalUrl: 'https://kitstak.app', appUrl: env.NEXT_PUBLIC_APP_URL ?? '' }),
    ).toBeNull();
  });
});

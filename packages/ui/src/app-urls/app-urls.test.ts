import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_DEV_APP_ORIGINS,
  PRODUCTION_APP_ORIGINS,
  appOriginsFromEnv,
  defaultAppOrigin,
  resolveAppOrigin,
  resolveAppOrigins,
} from './index';

const URL_VARS = [
  'NEXT_PUBLIC_PORTAL_URL',
  'NEXT_PUBLIC_CRM_URL',
  'NEXT_PUBLIC_WMS_URL',
  'NEXT_PUBLIC_PROJECTS_URL',
  'NEXT_PUBLIC_PULSE_URL',
  'NEXT_PUBLIC_CREW_URL',
  'NEXT_PUBLIC_LEDGER_URL',
  'NEXT_PUBLIC_VERCEL_ENV',
  'VERCEL_ENV',
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('app origins (F-70)', () => {
  it('a production build with no variables points every app at its real domain, never localhost', () => {
    const origins = resolveAppOrigins({}, { nodeEnv: 'production' });
    expect(origins).toEqual(PRODUCTION_APP_ORIGINS);
    expect(Object.values(origins).some((url) => url.includes('localhost'))).toBe(false);
    expect(origins.wms).toBe('https://wms.kitstak.app');
    expect(origins.crm).toBe('https://crm.kitstak.app');
  });

  it('dev and tests with no variables use the local dev ports', () => {
    expect(resolveAppOrigins({}, { nodeEnv: 'development' })).toEqual(LOCAL_DEV_APP_ORIGINS);
    expect(defaultAppOrigin('wms', 'test')).toBe('http://localhost:3000');
    expect(defaultAppOrigin('wms', 'production')).toBe('https://wms.kitstak.app');
  });

  it('a set variable wins, trimmed and without a trailing slash', () => {
    expect(resolveAppOrigin('crm', ' https://crm.example.com/ ', { nodeEnv: 'production' })).toBe(
      'https://crm.example.com',
    );
    // An e2e run builds for production and serves on localhost: an explicit value is kept off Vercel.
    expect(resolveAppOrigin('wms', 'http://localhost:4000', { nodeEnv: 'production' })).toBe(
      'http://localhost:4000',
    );
  });

  it('a blank or broken variable falls back like a missing one', () => {
    expect(resolveAppOrigin('wms', '', { nodeEnv: 'production' })).toBe('https://wms.kitstak.app');
    expect(resolveAppOrigin('wms', 'wms.kitstak.app', { nodeEnv: 'production' })).toBe(
      'https://wms.kitstak.app',
    );
  });

  it('a Vercel production deployment never links to localhost or a vercel.app host', () => {
    const options = { nodeEnv: 'production', vercelEnv: 'production' };
    expect(resolveAppOrigin('crm', 'https://crm-kitstakllc.vercel.app', options)).toBe(
      'https://crm.kitstak.app',
    );
    expect(resolveAppOrigin('wms', 'http://localhost:3000', options)).toBe('https://wms.kitstak.app');
    expect(resolveAppOrigin('crm', 'https://crm.kitstak.app', options)).toBe('https://crm.kitstak.app');
  });

  it('a Vercel preview keeps its vercel.app hosts', () => {
    expect(
      resolveAppOrigin('crm', 'https://crm-git-x.vercel.app', {
        nodeEnv: 'production',
        vercelEnv: 'preview',
      }),
    ).toBe('https://crm-git-x.vercel.app');
  });

  it('reads the build variables: the WMS switcher case from Dec 1 lands on the real domains', () => {
    for (const name of URL_VARS) vi.stubEnv(name, '');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_VERCEL_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_CRM_URL', 'https://crm-kitstakllc.vercel.app');
    const origins = appOriginsFromEnv();
    expect(origins.wms).toBe('https://wms.kitstak.app');
    expect(origins.crm).toBe('https://crm.kitstak.app');
  });
});

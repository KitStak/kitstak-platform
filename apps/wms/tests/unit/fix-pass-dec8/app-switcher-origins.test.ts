/**
 * F-70: the WMS app switcher sent WMS to http://localhost:3000 and CRM to a vercel.app host. The
 * switcher origins now come from the shared helper, which falls back to the real domains in a
 * production build and refuses dev and preview hosts on a Vercel production deployment.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(__dirname, '../../../..');
const SWITCHER_FILES = ['wms/src/components/layout/app-shell.tsx', 'wms/src/app/locked/locked-switcher.tsx'];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('WMS app switcher origins (F-70)', () => {
  it.each(SWITCHER_FILES)(
    '%s takes its origins from the shared helper, with no localhost fallback',
    (file) => {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).toContain('appOriginsFromEnv()');
      expect(source).not.toMatch(/\?\?\s*'http:\/\/localhost/);
    },
  );

  it('a production build with no URL variables links to wms.kitstak.app and crm.kitstak.app', async () => {
    for (const name of ['NEXT_PUBLIC_WMS_URL', 'NEXT_PUBLIC_CRM_URL', 'NEXT_PUBLIC_VERCEL_ENV', 'VERCEL_ENV'])
      vi.stubEnv(name, '');
    vi.stubEnv('NODE_ENV', 'production');
    const { appOriginsFromEnv } = await import('@kitstak/ui/app-urls');
    const urls = appOriginsFromEnv();
    expect(urls.wms).toBe('https://wms.kitstak.app');
    expect(urls.crm).toBe('https://crm.kitstak.app');
  });

  it('on a Vercel production deployment a vercel.app CRM value is replaced by crm.kitstak.app', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_VERCEL_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_CRM_URL', 'https://crm-kitstakllc.vercel.app');
    vi.stubEnv('NEXT_PUBLIC_WMS_URL', 'http://localhost:3000');
    const { appOriginsFromEnv } = await import('@kitstak/ui/app-urls');
    const urls = appOriginsFromEnv();
    expect(urls.crm).toBe('https://crm.kitstak.app');
    expect(urls.wms).toBe('https://wms.kitstak.app');
  });
});

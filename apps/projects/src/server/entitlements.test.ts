/**
 * The allow-all rule, the same in every app: only `ENTITLEMENTS_DEV_ALLOW_ALL=1` or `true` opens the
 * plan gate. Unset, the gate is enforced in development and test as well as in production, so a
 * script or cron run outside Next never opens every module by accident.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const moduleAccess = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string, feature?: string) => {
    moduleAccess.calls.push(`${orgId}:${module}`);
    if (feature) features.push(feature);
    return 'locked';
  },
}));
vi.mock('@/server/db', () => ({ db: {} }));

const features: string[] = [];
const { orgHasProjectsModule, entitlementsAllowAll, orgProjectsAccess, projectFeatureEnabled } =
  await import('./entitlements');

const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;
const ORG = '11111111-1111-4111-8111-111111111111';

describe('entitlementsAllowAll', () => {
  beforeEach(() => {
    moduleAccess.calls = [];
  });

  it('enforces the gate when the flag is unset or empty, whatever NODE_ENV says', () => {
    expect(entitlementsAllowAll(env({}))).toBe(false);
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(entitlementsAllowAll(env({ NODE_ENV }))).toBe(false);
      expect(entitlementsAllowAll(env({ NODE_ENV, ENTITLEMENTS_DEV_ALLOW_ALL: '' }))).toBe(false);
    }
  });

  it('opens only on 1 or true', () => {
    for (const value of ['1', 'true', ' TRUE ']) {
      expect(entitlementsAllowAll(env({ NODE_ENV: 'production', ENTITLEMENTS_DEV_ALLOW_ALL: value }))).toBe(
        true,
      );
    }
    for (const value of ['0', 'false', 'yes']) {
      expect(entitlementsAllowAll(env({ NODE_ENV: 'development', ENTITLEMENTS_DEV_ALLOW_ALL: value }))).toBe(
        false,
      );
    }
  });

  it('checks the organization switch for background work in self-hosted production', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', undefined);
    try {
      expect(await orgHasProjectsModule(ORG)).toBe(false);
      expect(moduleAccess.calls).toEqual([`${ORG}:projects`]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reads the entitlement in development when the flag is unset', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    try {
      expect(await orgProjectsAccess(ORG)).toBe('locked');
      expect(moduleAccess.calls).toEqual([`${ORG}:projects`]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it('checks field and automation switches in hosted environments even with billing bypass', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  try {
    features.length = 0;
    for (const id of ['projects.automations', 'projects.custom_fields.manage'] as const) {
      expect(await projectFeatureEnabled(ORG, id)).toBe(false);
    }
    expect(features).toEqual(['projects.automations', 'projects.custom_fields.manage']);
  } finally {
    vi.unstubAllEnvs();
  }
});

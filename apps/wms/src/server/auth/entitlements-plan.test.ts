/**
 * The WMS plan gate (docs/billing/CONTRACTS.md section 18): WMS not in the plan refuses every
 * request, view only lets reads through and refuses every change with PLAN_READ_ONLY, except the
 * short list of requests that change no warehouse data. The access level itself is decided in
 * `@kitstak/entitlements` (tested there).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';

/** An en dash, an em dash, or two hyphens in a row: none may appear in UI copy. */
const DASHES = new RegExp('[\\u2013\\u2014]|-{2}');

const access = vi.hoisted(() => ({ current: 'full' as 'full' | 'read_only' | 'locked' }));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: vi.fn(async () => access.current),
}));

const {
  allowedInViewOnly,
  entitlementsAllowAll,
  PLAN_LOCKED_MESSAGE,
  PLAN_READ_ONLY_MESSAGE,
  requireWmsEntitlement,
  wmsAccessForOrg,
  wmsModuleEntitledForOrg,
} = await import('./entitlements');

const db = {} as AppDb;
const ORG = '11111111-1111-4111-8111-111111111111';

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

describe('requireWmsEntitlement', () => {
  beforeEach(() => {
    access.current = 'full';
    // vitest.config sets allow-all for the run; the explicit '0' turns the gate on.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('checks the organization switch before provisioning in self-hosted production', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', undefined);
    access.current = 'locked';
    expect(await wmsModuleEntitledForOrg(db, ORG)).toBe(false);
  });

  it('lets every method through with full access', async () => {
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      await expect(requireWmsEntitlement(db, ORG, '/api/orders', method)).resolves.toBe('full');
    }
  });

  it('view only: reads pass, every change is refused with the one plain sentence', async () => {
    access.current = 'read_only';
    await expect(requireWmsEntitlement(db, ORG, '/api/orders', 'GET')).resolves.toBe('read_only');
    await expect(requireWmsEntitlement(db, ORG, '/api/orders')).resolves.toBe('read_only');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const error = await caught(() => requireWmsEntitlement(db, ORG, '/api/orders', method));
      expect(error).toMatchObject({
        code: 'PLAN_READ_ONLY',
        status: 402,
        message: 'Your plan is view only right now. Pick a plan in the Portal to make changes.',
      });
    }
    expect(PLAN_READ_ONLY_MESSAGE).toBe(
      'Your plan is view only right now. Pick a plan in the Portal to make changes.',
    );
  });

  it('view only: exports, previews, sign out, context and preference saves keep working', async () => {
    access.current = 'read_only';
    for (const path of [
      '/api/exports',
      '/api/reports/exports',
      '/api/orders/ship-preview',
      '/api/lp-numbers/removal-preview',
      '/api/printouts/preview',
      '/api/billing/calculate/preview',
      '/api/auth/sign-out',
      '/api/tenancy/switch',
      '/api/me',
      '/api/grid-prefs/orders',
      '/api/notifications/read',
    ]) {
      await expect(requireWmsEntitlement(db, ORG, path, 'POST'), path).resolves.toBe('read_only');
    }
  });

  it('not in the plan: every request is refused, reads too', async () => {
    access.current = 'locked';
    for (const method of ['GET', 'POST']) {
      const error = await caught(() => requireWmsEntitlement(db, ORG, '/api/orders', method));
      expect(error).toMatchObject({ code: 'ENTITLEMENT_MISSING', status: 402, message: PLAN_LOCKED_MESSAGE });
    }
    // Not even an export or a preview.
    expect(await caught(() => requireWmsEntitlement(db, ORG, '/api/exports', 'POST'))).toMatchObject({
      code: 'ENTITLEMENT_MISSING',
    });
  });

  it('health, the cron tick and bootstrap always answer', async () => {
    access.current = 'locked';
    for (const path of ['/api/health', '/api/cron/tick', '/api/admin/bootstrap']) {
      await expect(requireWmsEntitlement(db, ORG, path, 'POST')).resolves.toBeUndefined();
    }
  });

  it('answers full without reading anything while the allow all switch is on', async () => {
    access.current = 'locked';
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await wmsAccessForOrg(db, ORG)).toBe('full');
    await expect(requireWmsEntitlement(db, ORG, '/api/orders', 'POST')).resolves.toBe('full');
  });

  it('enforces the plan in development and test when the switch is unset', async () => {
    access.current = 'locked';
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', undefined);
    for (const nodeEnv of ['development', 'test']) {
      vi.stubEnv('NODE_ENV', nodeEnv);
      expect(await wmsAccessForOrg(db, ORG)).toBe('locked');
      expect(await caught(() => requireWmsEntitlement(db, ORG, '/api/orders', 'GET'))).toMatchObject({
        code: 'ENTITLEMENT_MISSING',
      });
    }
  });
});

describe('entitlementsAllowAll', () => {
  const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;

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
});

describe('allowedInViewOnly', () => {
  it('does not let ordinary writes through', () => {
    for (const path of [
      '/api/orders',
      '/api/warehouses',
      '/api/warehouses/bulk-active',
      '/api/tenancy/warehouse',
      '/api/billing/calculate',
      '/api/printouts',
      '/api/me/password',
      '/api/exports/delete',
      '/api/previewer',
    ]) {
      expect(allowedInViewOnly(path), path).toBe(false);
    }
  });

  it('keeps its sentences short and free of dashes', () => {
    for (const text of [PLAN_READ_ONLY_MESSAGE, PLAN_LOCKED_MESSAGE]) {
      expect(text).not.toMatch(DASHES);
      for (const sentence of text.split(/(?<=\.)\s+/))
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
    }
  });
});

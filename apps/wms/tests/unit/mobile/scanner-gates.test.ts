/**
 * DYN-25, the part that exists: the handheld screens (RF receiving, count by scan, pack by scan)
 * are driven by these routes, and each one is gated on the server. A person with no session, a
 * person without the permission, an organization without the WMS and a view only plan are all
 * refused by the route itself, whatever the screen shows. Handheld picking does not exist yet and
 * is not covered here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  clearEntitlementsCache,
  grantModule,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { ensurePlatformOrg } = await import('@/server/auth/credentials');
const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');
const scanJobs = await import('@/app/api/counts/scan-jobs/route');
const takeJob = await import('@/app/api/counts/scan-jobs/take/route');
const packScan = await import('@/app/api/packing/scan/route');
const poList = await import('@/app/api/purchase-orders/route');
const poReceive = await import('@/app/api/purchase-orders/[id]/receive/route');

const BASE = 'http://localhost:3000';
function request(method: 'GET' | 'POST', path: string, cookie?: string, body?: unknown): NextRequest {
  const headers = new Headers({ host: 'localhost:3000', origin: BASE });
  if (cookie) headers.set('cookie', cookie);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const noParams = { params: Promise.resolve({}) };
const poParams = { params: Promise.resolve({ id: 'no-such-po' }) };

/** Every route a handheld screen calls: the screen, a read or a change, and how to call it. */
function routes(cookie?: string) {
  return [
    {
      screen: 'count by scan · your jobs',
      change: false,
      run: () => scanJobs.GET(request('GET', '/api/counts/scan-jobs?view=mine', cookie), noParams),
    },
    {
      screen: 'count by scan · take a job',
      change: true,
      run: () =>
        takeJob.POST(
          request('POST', '/api/counts/scan-jobs/take', cookie, { jobId: 'no-such-job' }),
          noParams,
        ),
    },
    {
      screen: 'pack by scan',
      change: false,
      run: () =>
        packScan.GET(
          request('GET', `/api/packing/scan?warehouseId=${current.ids.wh1}&mode=tote&code=NOPE`, cookie),
          noParams,
        ),
    },
    {
      screen: 'RF receiving · open purchase orders',
      change: false,
      run: () => poList.GET(request('GET', '/api/purchase-orders', cookie), noParams),
    },
    {
      screen: 'RF receiving · receive',
      change: true,
      run: () =>
        poReceive.POST(request('POST', '/api/purchase-orders/no-such-po/receive', cookie, {}), poParams),
    },
  ] as const;
}

const entitlementsDb = () => current.db as unknown as EntitlementsDb;
const code = async (response: Response) => ((await response.json()) as { code?: string }).code;

describe('handheld screen routes are gated on the server (DYN-25)', () => {
  beforeEach(async () => {
    current = await seededDb();
    clearEntitlementsCache();
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 180_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    clearEntitlementsCache();
    forgetSignInCookies(current.db);
    await current.close();
  });

  it('refuses a request with no session', async () => {
    const orgId = await ensurePlatformOrg(current.db);
    await grantModule(entitlementsDb(), orgId, 'wms');
    for (const route of routes()) expect((await route.run()).status, route.screen).toBe(401);
  });

  it('refuses a person whose role has none of the permissions, and lets an admin through', async () => {
    const orgId = await ensurePlatformOrg(current.db);
    await grantModule(entitlementsDb(), orgId, 'wms');
    // The viewer keeps read permissions only: every change is refused, and so is the count job list.
    const viewer = await signInCookieForUser(current.db, current.ids.viewer);
    const refused = routes(viewer).filter((route) => route.change || route.screen.startsWith('count'));
    expect(refused).toHaveLength(3);
    for (const route of refused) {
      const response = await route.run();
      expect(response.status, route.screen).toBe(403);
      expect(await code(response), route.screen).toBe('FORBIDDEN');
    }
    // An admin passes every gate. Made-up ids then miss in the handler, which is not a refusal.
    const admin = await signInCookieForUser(current.db, current.ids.admin);
    for (const route of routes(admin)) {
      const status = (await route.run()).status;
      expect([401, 402, 403], route.screen).not.toContain(status);
      expect(status, route.screen).toBeLessThan(500);
    }
  });

  it('refuses every route when the organization does not have the WMS', async () => {
    const orgId = await ensurePlatformOrg(current.db);
    await revokeModule(entitlementsDb(), orgId, 'wms');
    const admin = await signInCookieForUser(current.db, current.ids.admin);
    for (const route of routes(admin)) {
      const response = await route.run();
      expect(response.status, route.screen).toBe(402);
      expect(await code(response), route.screen).toBe('ENTITLEMENT_MISSING');
    }
  });

  it('view only plan: the screens still read, and no scan changes anything', async () => {
    const orgId = await ensurePlatformOrg(current.db);
    await setEntitlement(entitlementsDb(), {
      orgId,
      module: 'wms',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
    const admin = await signInCookieForUser(current.db, current.ids.admin);
    for (const route of routes(admin)) {
      const response = await route.run();
      if (route.change) {
        expect(response.status, route.screen).toBe(402);
        expect(await code(response), route.screen).toBe('PLAN_READ_ONLY');
      } else {
        expect([401, 402, 403], route.screen).not.toContain(response.status);
        expect(response.status, route.screen).toBeLessThan(500);
      }
    }
  });
});

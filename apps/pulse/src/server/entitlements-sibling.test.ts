/**
 * `orgSiblingLevels` (CR-4, F-127): one read of the org's entitlement rows answers every app, and
 * `recheck` reads them again only when an app is below full, so a write never acts on a stale
 * view only or locked answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { status: string; source: string; periodEnd: Date | null } | null;
const mocks = vi.hoisted(() => ({
  cached: {} as Record<string, Row>,
  fresh: {} as Record<string, Row>,
  cachedReads: 0,
  freshReads: 0,
  allowAll: false,
}));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, fn: () => unknown) => fn() }));
vi.mock('@kitstak/entitlements', async (importOriginal) => {
  const real = await importOriginal<typeof import('@kitstak/entitlements')>();
  return {
    ...real,
    entitlementsAllowAll: () => mocks.allowAll,
    getEntitlements: async () => {
      mocks.cachedReads += 1;
      return mocks.cached;
    },
    getEntitlementsFresh: async () => {
      mocks.freshReads += 1;
      return mocks.fresh;
    },
  };
});

const { orgSiblingLevels } = await import('./entitlements');
const ORG = '11111111-1111-4111-8111-111111111111';
const active: Row = { status: 'active', source: 'manual', periodEnd: null };
const lapsedTrial: Row = { status: 'trialing', source: 'trial', periodEnd: new Date('2020-01-01T00:00:00Z') };

beforeEach(() => {
  mocks.cached = {};
  mocks.fresh = {};
  mocks.cachedReads = 0;
  mocks.freshReads = 0;
  mocks.allowAll = false;
});

describe('orgSiblingLevels', () => {
  it('answers every app from one read of the rows', async () => {
    mocks.cached = { crm: active, wms: lapsedTrial, projects: null };
    expect(await orgSiblingLevels(ORG, ['crm', 'wms', 'projects'], 'read')).toEqual({
      crm: 'full',
      wms: 'read_only',
      projects: 'off',
    });
    expect(await orgSiblingLevels(ORG, ['crm', 'wms', 'projects'], 'write')).toEqual({
      crm: 'full',
      wms: 'off',
      projects: 'off',
    });
    expect(mocks.cachedReads).toBe(2);
    expect(mocks.freshReads).toBe(0);
  });

  it('reads the rows again for a recheck when an app is below full', async () => {
    mocks.cached = { crm: lapsedTrial };
    mocks.fresh = { crm: active };
    expect(await orgSiblingLevels(ORG, ['crm'], 'write', { recheck: true })).toEqual({ crm: 'full' });
    expect(mocks.freshReads).toBe(1);
  });

  it('does not read again when every app is full', async () => {
    mocks.cached = { crm: active, wms: active };
    await orgSiblingLevels(ORG, ['crm', 'wms'], 'write', { recheck: true });
    expect(mocks.freshReads).toBe(0);
  });

  it('answers full for every app under allow-all, with no read', async () => {
    mocks.allowAll = true;
    expect(await orgSiblingLevels(ORG, ['crm', 'wms'], 'write')).toEqual({ crm: 'full', wms: 'full' });
    expect(mocks.cachedReads + mocks.freshReads).toBe(0);
  });
});

/**
 * The background sync writes Crew rows from the other apps, so it runs only while Crew is at full
 * access (LC-2), whoever starts it: the cron tick or the Connected apps page. View only, locked and
 * an access read that fails all skip it, and it never throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({ access: 'full' as Access, looked: [] as string[] }));

vi.mock('@/server/db', () => ({ db: { execute: async () => ({ rows: [] }) } }));
vi.mock('@/server/db/scope', async (original) => ({
  ...(await original<typeof import('@/server/db/scope')>()),
  asSystem: (_reason: string, run: () => unknown) => run(),
  withOrg: (_orgId: string, run: () => unknown) => run(),
}));
vi.mock('@/server/entitlements', () => ({
  orgCrewAccess: vi.fn(async () => {
    if (state.access === 'error') throw new Error('entitlements down');
    return state.access;
  }),
}));
vi.mock('./sibling', async (original) => ({
  ...(await original<typeof import('./sibling')>()),
  siblingStates: vi.fn(async (orgId: string) => {
    state.looked.push(orgId);
    const off = { state: 'not_installed' };
    return { pulse: off, projects: off, wms: off, crm: off };
  }),
}));

const { syncIfStale } = await import('./sync');

const ctx = {
  orgId: '11111111-1111-4111-8111-111111111111',
  orgSlug: 'kitstak',
  userId: '00000000-0000-0000-0000-000000000000',
  userName: 'Crew',
  orgRole: 'owner',
  actorKind: 'integration',
} as Parameters<typeof syncIfStale>[0];

describe('syncIfStale and the access level (LC-2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.access = 'full';
    state.looked = [];
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('syncs at full access', async () => {
    await syncIfStale(ctx, 'page');
    expect(state.looked).toEqual([ctx.orgId]);
  });

  it.each(['read_only', 'locked', 'error'] as const)('does nothing when Crew is %s', async (access) => {
    state.access = access;
    await expect(syncIfStale(ctx, 'page')).resolves.toBeUndefined();
    await expect(syncIfStale(ctx, 'cron')).resolves.toBeUndefined();
    expect(state.looked).toEqual([]);
  });
});

/**
 * The scheduler tick writes (attendance rollover, card notices, the sibling sync), so it runs only
 * for workspaces where Crew is at full access (LC-2). View only, locked and a failed access read are
 * skipped; one workspace failing never stops the others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({
  access: {} as Record<string, Access>,
  sites: [] as { id: string; orgId: string; timezone: string; last: string | null }[],
  rolled: [] as string[],
  notices: [] as string[],
  synced: [] as string[],
  failRollover: new Set<string>(),
}));

vi.mock('@/server/db', () => {
  const chain: Record<string, unknown> = {};
  for (const name of ['select', 'from', 'where']) chain[name] = () => chain;
  chain.then = (resolve: (rows: unknown) => void) => resolve(state.sites);
  return { db: { ...chain, transaction: async (run: (tx: unknown) => unknown) => run({}) } };
});
vi.mock('@/server/db/scope', () => ({
  asSystem: (_reason: string, run: () => unknown) => run(),
  withOrg: (_orgId: string, run: () => unknown) => run(),
}));
vi.mock('@/server/entitlements', () => ({
  orgSiblingLevels: async () => ({ projects: 'full', wms: 'full', crm: 'full' }),
  orgCrewAccess: vi.fn(async (org: { id: string }) => {
    const access = state.access[org.id] ?? 'full';
    if (access === 'error') throw new Error('entitlements down');
    return access;
  }),
}));
vi.mock('./attendance-engine', () => ({
  rolloverDue: () => true,
  rolloverSite: vi.fn(async (_tx: unknown, orgId: string) => {
    if (state.failRollover.has(orgId)) throw new Error('rollover broke');
    state.rolled.push(orgId);
    return { added: 1, removed: 0 };
  }),
}));
vi.mock('./cert-notices', () => ({
  sendCertNotices: vi.fn(async (_tx: unknown, orgId: string) => {
    state.notices.push(orgId);
    return { notices: 1 };
  }),
}));
vi.mock('@/server/integrations/sync', () => ({
  syncIfStale: vi.fn(async (ctx: { orgId: string }) => {
    state.synced.push(ctx.orgId);
  }),
}));

const { runTick } = await import('./cron');

describe('Crew scheduler tick and the access level (LC-2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.access = { full: 'full', other: 'full', view: 'read_only', locked: 'locked', broken: 'error' };
    state.sites = ['full', 'other', 'view', 'locked', 'broken'].map((orgId) => ({
      id: `site-${orgId}`,
      orgId,
      timezone: 'UTC',
      last: null,
    }));
    state.rolled = [];
    state.notices = [];
    state.synced = [];
    state.failRollover = new Set();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('runs for full workspaces only; view only, locked and an unreadable workspace are skipped', async () => {
    const result = await runTick(new Date('2026-12-10T12:00:00Z'));
    expect(state.rolled).toEqual(['full', 'other']);
    expect(state.notices).toEqual(['full', 'other']);
    expect(state.synced).toEqual(['full', 'other']);
    expect(result).toMatchObject({ sitesChecked: 5, sitesRolled: 2, certNotices: 2, synced: 2, skipped: 3 });
  });

  it('one workspace failing does not stop the others', async () => {
    state.failRollover = new Set(['full']);
    const result = await runTick(new Date('2026-12-10T12:00:00Z'));
    expect(state.rolled).toEqual(['other']);
    expect(state.notices).toEqual(['full', 'other']);
    expect(result).toMatchObject({ sitesRolled: 1, failed: 1, skipped: 3 });
  });
});

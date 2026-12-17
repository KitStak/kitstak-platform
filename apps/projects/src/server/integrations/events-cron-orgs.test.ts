/**
 * The cron picks the orgs to drain among those that may run (LC-2): held orgs (view only, locked,
 * unreadable) are skipped without taking one of the cron's slots, so more held orgs than the limit
 * never keep a full org's events waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HELD = Array.from({ length: 60 }, (_, index) => `org-h${String(index).padStart(2, '0')}`);
const FULL = 'org-z-full';

const state = vi.hoisted(() => ({
  candidates: [] as string[],
  signals: [] as string[],
  served: 0,
  access: {} as Record<string, string>,
}));

vi.mock('@/server/db', () => {
  const chain: Record<string, unknown> = {};
  for (const name of ['selectDistinct', 'from', 'where', 'orderBy']) chain[name] = () => chain;
  // Serves the candidate orgs in order, as many as each query asks for.
  chain.limit = async (count: number) => {
    const page = state.candidates.slice(state.served, state.served + count).map((orgId) => ({ orgId }));
    state.served += page.length;
    return page;
  };
  chain.execute = async () => ({ rows: state.signals.map((org_id) => ({ org_id })) });
  return { db: chain };
});
vi.mock('@/server/entitlements', () => ({
  orgProjectsAccess: vi.fn(async (orgId: string) => {
    const access = state.access[orgId] ?? 'read_only';
    if (access === 'error') throw new Error('entitlements down');
    return access;
  }),
}));
vi.mock('./detect', () => ({ tableExists: async () => true }));

const { orgsWithPendingEvents } = await import('./events');

describe('orgsWithPendingEvents (cron) and held orgs', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.candidates = [...HELD, FULL];
    state.signals = [];
    state.served = 0;
    state.access = { [FULL]: 'full', 'org-h01': 'locked', 'org-h02': 'error' };
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('finds the full org behind more held orgs than the limit', async () => {
    expect(await orgsWithPendingEvents(50)).toEqual([FULL]);
  });

  it('merges signal-only orgs with legacy work once and excludes held orgs', async () => {
    state.signals = ['org-a', 'org-b', FULL];
    state.access['org-b'] = 'full';
    expect(await orgsWithPendingEvents(50)).toEqual(['org-b', FULL]);
  });

  it('stops at the limit of orgs that may run', async () => {
    state.access = Object.fromEntries([...HELD, FULL].map((orgId) => [orgId, 'full']));
    expect(await orgsWithPendingEvents(50)).toHaveLength(50);
  });
});

/**
 * The integration event drain writes tasks, notes and automation runs, so it runs only while
 * Projects is at full access (LC-2), whoever starts it: the cron, a CRM wake or a page load. Below
 * full, or when the access read fails, nothing is claimed and the events stay pending.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({ access: 'full' as Access, looked: 0, claims: 0, signals: 0 }));

vi.mock('@/server/db', () => ({
  db: {
    transaction: async (work: (tx: { execute: () => Promise<{ rows: never[] }> }) => Promise<unknown>) =>
      work({
        execute: async () => {
          state.signals += 1;
          return { rows: [] };
        },
      }),
    execute: async () => {
      state.claims += 1;
      return { rows: [] };
    },
  },
}));
vi.mock('@/server/entitlements', () => ({
  orgProjectsAccess: vi.fn(async () => {
    if (state.access === 'error') throw new Error('entitlements down');
    return state.access;
  }),
}));
vi.mock('./detect', () => ({
  tableExists: vi.fn(async () => {
    state.looked += 1;
    return true;
  }),
}));

const { drainIntegrationEvents } = await import('./events');

const ctx = (orgId: string) => ({
  orgId,
  orgSlug: orgId,
  userId: 'owner',
  userName: 'KitStak',
  orgRole: 'owner' as const,
  actorKind: 'integration' as const,
});

describe('integration event drain and the access level (LC-2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.access = 'full';
    state.looked = 0;
    state.claims = 0;
    state.signals = 0;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('claims events at full access', async () => {
    await drainIntegrationEvents(ctx('org-full'), { force: true });
    // One look for signals and one for workflow events (EVT-06).
    expect(state.signals).toBe(2);
    expect(state.looked).toBe(1);
    expect(state.claims).toBeGreaterThan(0);
  });

  it.each(['read_only', 'locked', 'error'] as const)('claims nothing when Projects is %s', async (access) => {
    state.access = access;
    expect(await drainIntegrationEvents(ctx(`org-${access}`), { force: true })).toBe(0);
    expect(state.signals).toBe(0);
    expect(state.looked).toBe(0);
    expect(state.claims).toBe(0);
  });
});

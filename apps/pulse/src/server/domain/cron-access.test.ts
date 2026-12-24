/**
 * CFG-10, N-8 (CONFIGURATION_MATRIX.md 4.3): the Pulse tick syncs, makes repeating costs and raises
 * alerts, so it runs only for workspaces where Pulse is at full access (LC-2). View only, locked and
 * a failed access read are skipped, and one workspace never stops the others.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({
  access: {} as Record<string, Access>,
  synced: [] as string[],
  costs: [] as string[],
  alerts: [] as string[],
}));

vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/db/scope', () => ({
  asSystem: (_reason: string, run: () => unknown) => run(),
  scoped: (fn: unknown) => fn,
}));
vi.mock('@kitstak/db/tenant-settings', () => ({ scheduledScopes: async () => [undefined] }));
vi.mock('./_shared', () => ({
  // The three reads of the tick: the workspaces, the person it acts for, the open jobs.
  rows: async (_db: unknown, query: { queryChunks: unknown[] }) => {
    const text = JSON.stringify(query.queryChunks);
    if (text.includes('pulse.settings')) return Object.keys(state.access).map((org_id) => ({ org_id }));
    if (text.includes('core.organization')) return [{ slug: 'org', user_id: 'owner' }];
    return [];
  },
}));
vi.mock('@/server/entitlements', () => ({
  orgHasPulseModule: async (orgId: string) => {
    const access = state.access[orgId];
    if (access === 'error') throw new Error('entitlements down');
    return access === 'full';
  },
}));
vi.mock('./sync', () => ({
  syncIfStale: async (ctx: { orgId: string }) => void state.synced.push(ctx.orgId),
}));
vi.mock('./overhead', () => ({
  runDueRecurringCosts: async (ctx: { orgId: string }) => {
    state.costs.push(ctx.orgId);
    return { made: 1, skippedClosed: 0, refused: 0, ledgerConnected: false, ledgerUnknown: false };
  },
}));
vi.mock('./alerts', () => ({
  evaluateAlerts: async (ctx: { orgId: string }) => {
    state.alerts.push(ctx.orgId);
    return { created: 1, updated: 0, resolved: 0 };
  },
}));
vi.mock('./job-stats', () => ({ recomputeJobs: async () => undefined }));
vi.mock('./notifications', () => ({ purgeOldNotifications: async () => 0 }));

const { runTick } = await import('./cron');

describe('Pulse scheduler tick and the access level (LC-2)', () => {
  beforeEach(() => {
    state.access = { broken: 'error', view: 'read_only', full: 'full', locked: 'locked', other: 'full' };
    state.synced = [];
    state.costs = [];
    state.alerts = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('N-8: runs for full workspaces only; view only, locked and an unreadable workspace are skipped', async () => {
    const result = await runTick();
    expect(state.synced).toEqual(['full', 'other']);
    expect(state.costs).toEqual(['full', 'other']);
    expect(state.alerts).toEqual(['full', 'other']);
    expect(result).toEqual({ orgs: 2, jobs: 0, alertsCreated: 2, repeatingCostsMade: 2, failed: 1 });
  });
});

/**
 * Pulse profit with a view only Pulse (CR-4, F-127): the jobs still show, read only, with no
 * logging, job management or new job link, whatever the person's Pulse role allows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: 'read_only' as 'full' | 'read_only' | 'locked' }));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/env', () => ({ appUrls: () => ({ pulse: 'https://pulse.test' }) }));
vi.mock('@kitstak/pulse-bridge/programs', () => ({ searchProgramJobs: vi.fn() }));
vi.mock('@kitstak/pulse-bridge', () => ({
  emitBridgeEvent: vi.fn(),
  resolvePulseAccess: vi.fn(),
  pulseAvailability: async () => ({ installed: true }),
  pulseUrls: () => ({
    path: (p: string) => `https://pulse.test${p}`,
    log: (n: string) => `log/${n}`,
    newJobFromProject: () => 'new-job',
  }),
  getJobsForRecord: async () => ({
    available: true,
    moneyHidden: false,
    access: { canLog: true, canManageJobs: true },
    jobs: [{ number: 'J-1', path: '/jobs/J-1' }],
    totals: null,
  }),
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgModuleFlags: async () => ({ pulse: mocks.access === 'full' }),
    orgSiblingLevel: async (_org: string, _module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access, use),
  };
});

const { pulseProfit } = await import('./pulse-profit');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111', userId: 'u-1' } as Parameters<
  typeof pulseProfit
>[0];
const project = { id: 'p-1', name: 'Launch' };

describe('pulseProfit by Pulse access', () => {
  beforeEach(() => {
    mocks.access = 'read_only';
  });

  it('a view only Pulse shows its jobs with every action off', async () => {
    const result = await pulseProfit(ctx, project);
    expect(result.available).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result).toMatchObject({ readOnly: true, canLog: false, canManageJobs: false, createJobUrl: null });
  });

  it('a full Pulse keeps the actions the role allows', async () => {
    mocks.access = 'full';
    expect(await pulseProfit(ctx, project)).toMatchObject({
      readOnly: false,
      canLog: true,
      canManageJobs: true,
      createJobUrl: 'new-job',
    });
  });

  it('a locked Pulse is not licensed', async () => {
    mocks.access = 'locked';
    expect(await pulseProfit(ctx, project)).toMatchObject({
      available: false,
      reason: 'not_licensed',
      jobs: [],
    });
  });
});

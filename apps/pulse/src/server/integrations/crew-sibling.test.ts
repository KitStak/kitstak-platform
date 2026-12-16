/**
 * Crew hours close Pulse's manual punches (CR-4 `closes_fallback`, F-127): only a Crew at full
 * access counts as ready. A view only Crew reads as absent, so the punches open again and the
 * Crew sync and wage pull stay off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  access: 'read_only' as 'full' | 'read_only' | 'locked',
}));

vi.mock('server-only', () => ({}));
vi.mock('./detect', () => ({ siblingDb: { execute: mocks.execute } }));
vi.mock('@kitstak/crew-bridge', () => ({
  crewAvailability: async () => ({ installed: true }),
  tableExists: async () => true,
  getClassWages: vi.fn(),
  getSuggestedJobHours: vi.fn(),
  markWagesSentToPulse: vi.fn(),
  listApprovedHours: vi.fn(),
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgSiblingLevel: async (_org: string, _module: string, use: 'read' | 'write' | 'closes_fallback') =>
      siblingLevel(mocks.access, use),
  };
});

const { crewReady, crewOwnsTime } = await import('./crew');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111' } as Parameters<typeof crewReady>[0];

describe('crewReady by Crew access', () => {
  beforeEach(() => {
    mocks.access = 'read_only';
  });

  it('a view only Crew is not ready, so the manual punches stay open', async () => {
    expect(await crewReady(ctx)).toBe(false);
  });

  it('a locked Crew is not ready', async () => {
    mocks.access = 'locked';
    expect(await crewReady(ctx)).toBe(false);
  });

  it('a full Crew is ready', async () => {
    mocks.access = 'full';
    expect(await crewReady(ctx)).toBe(true);
  });
});

describe('Crew ownership before a Pulse write', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.execute.mockReset();
  });

  it.each(['locked', 'read_only'] as const)('keeps manual entry open with %s Crew', async (level) => {
    mocks.access = level;
    expect(await crewOwnsTime(ctx.orgId)).toBe(false);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('checks a new installation again on the next write', async () => {
    mocks.execute
      .mockResolvedValueOnce({ rows: [{ installed: false }] })
      .mockResolvedValueOnce({ rows: [{ installed: true }] });
    expect(await crewOwnsTime(ctx.orgId)).toBe(false);
    expect(await crewOwnsTime(ctx.orgId)).toBe(true);
  });

  it('stops a write on a failed or incomplete ownership check', async () => {
    mocks.execute.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ rows: [] });
    await expect(crewOwnsTime(ctx.orgId)).rejects.toThrow('unavailable');
    await expect(crewOwnsTime(ctx.orgId)).rejects.toThrow('Could not check Crew availability');
  });
});

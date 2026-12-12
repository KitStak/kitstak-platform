/**
 * Crew hours close Pulse's manual punches (CR-4 `closes_fallback`, F-127): only a Crew at full
 * access counts as ready. A view only Crew reads as absent, so the punches open again and the
 * Crew sync and wage pull stay off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: 'read_only' as 'full' | 'read_only' | 'locked' }));

vi.mock('server-only', () => ({}));
vi.mock('./detect', () => ({ siblingDb: {} }));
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

const { crewReady } = await import('./crew');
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

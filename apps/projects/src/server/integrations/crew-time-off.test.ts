/**
 * Fail soft (docs/crew/SPEC.md 8.3, 12 Phase 8): the workload "Out" days read answers no days when the
 * org is not entitled to Crew, when Crew is not installed and when the read throws.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: 'full' as 'full' | 'read_only' | 'locked',
  answer: { available: true, rows: [] } as unknown,
  calls: 0,
  throws: false,
}));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgSiblingLevel: async (_org: string, _module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access, use),
  };
});
vi.mock('@kitstak/crew-bridge', () => ({
  getTimeOff: vi.fn(async () => {
    mocks.calls += 1;
    if (mocks.throws) throw new Error('down');
    return mocks.answer;
  }),
}));

const { readCrewTimeOff } = await import('./crew-time-off');
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const RANGE = { from: '2026-12-07', to: '2026-12-20', userIds: [USER] };

describe('readCrewTimeOff', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.answer = { available: true, rows: [] };
    mocks.calls = 0;
    mocks.throws = false;
  });

  it('passes on the days of linked people only', async () => {
    mocks.answer = {
      available: true,
      rows: [
        { personId: 'p1', userId: USER, date: '2026-12-08', fullDay: true },
        { personId: 'p2', userId: null, date: '2026-12-09', fullDay: true },
      ],
    };
    expect(await readCrewTimeOff({ orgId: ORG }, RANGE)).toEqual({
      available: true,
      days: [{ userId: USER, date: '2026-12-08', fullDay: true }],
    });
  });

  it('answers no days, without reading, for an org without Crew in its plan', async () => {
    mocks.access = 'locked';
    expect(await readCrewTimeOff({ orgId: ORG }, RANGE)).toEqual({ available: false, days: [] });
    expect(mocks.calls).toBe(0);
  });

  it('still reads the days when Crew is view only (CR-4, F-127)', async () => {
    mocks.access = 'read_only';
    mocks.answer = {
      available: true,
      rows: [{ personId: 'p1', userId: USER, date: '2026-12-08', fullDay: true }],
    };
    expect(await readCrewTimeOff({ orgId: ORG }, RANGE)).toEqual({
      available: true,
      days: [{ userId: USER, date: '2026-12-08', fullDay: true }],
    });
  });

  it('answers no days when Crew is not installed or the read fails', async () => {
    mocks.answer = { available: false, reason: 'not_installed' };
    expect(await readCrewTimeOff({ orgId: ORG }, RANGE)).toEqual({ available: false, days: [] });
    mocks.throws = true;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await readCrewTimeOff({ orgId: ORG }, RANGE)).toEqual({ available: false, days: [] });
    quiet.mockRestore();
  });

  it('ignores ids that are not user ids', async () => {
    expect(await readCrewTimeOff({ orgId: ORG }, { ...RANGE, userIds: ['nope', ''] })).toEqual({
      available: false,
      days: [],
    });
    expect(mocks.calls).toBe(0);
  });
});

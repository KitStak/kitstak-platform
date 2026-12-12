/**
 * The sibling rule in Crew's readers (CR-4, F-127). A display read (`read`: the plan's job paces and
 * the loaded rate beside it, the Connected apps page) reads a view only Pulse; the default `write`
 * (syncs, the site and people link checks, the kiosk job list, "Use my last 90 days") reads it only
 * at full access; a locked Pulse is read by nothing. Detection is mocked with the real
 * `siblingLevel`, and the Pulse bridge answers every call it gets.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleAccess } from '@kitstak/entitlements';

const mocks = vi.hoisted(() => ({ access: 'full' as ModuleAccess, bridgeCalls: 0 }));

vi.mock('server-only', () => ({}));
vi.mock('./sibling', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  const states = (use: 'read' | 'write' = 'write') => {
    const level = siblingLevel(mocks.access, use);
    const one = {
      state: level === 'off' ? 'not_on_plan' : 'connected',
      readOnly: level === 'read_only',
      wmsSchema: null,
    };
    return { pulse: one, projects: one, wms: one, crm: one };
  };
  return {
    siblingStates: vi.fn(async (_orgId: string, use?: 'read' | 'write') => states(use)),
    siblingRows: vi.fn(async () => []),
    siblingTableExists: vi.fn(async () => true),
    siblingDb: { execute: vi.fn(async () => []) },
    logSoftFail: vi.fn(),
    wmsTableSql: vi.fn(),
  };
});
vi.mock('@kitstak/pulse-bridge', () => {
  const answer = <T>(value: T) => {
    mocks.bridgeCalls += 1;
    return value;
  };
  return {
    getTargetPace: vi.fn(async (_db: unknown, input: { pulseJobIds: readonly string[] }) =>
      answer({
        available: true,
        rows: input.pulseJobIds.map((jobId) => ({
          jobId,
          number: 'J-1',
          name: 'Kitting',
          unitLabel: 'kits',
          unitsPerLaborHour: '12',
          siteId: null,
        })),
      }),
    ),
    getLoadedRate: vi.fn(async () =>
      answer({ available: true, loadedRateCents: 3100, wageCents: 2200, source: 'class' }),
    ),
    listFloorJobs: vi.fn(async () =>
      answer({ available: true, rows: [{ id: 'j1', number: 'J-1', name: 'Kitting' }] }),
    ),
    getIndirectShare: vi.fn(async () =>
      answer({ available: true, shareBp: 1250, paidHours: '8', notOnJobHours: '1' }),
    ),
    listLaborClasses: vi.fn(async () => answer({ available: true, rows: [] })),
  };
});

const readers = await import('./readers');
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const JOB = '44444444-4444-4444-8444-444444444444';
const RATE_INPUT = { laborClassId: 'c1', pulseSiteId: 's1', date: '2026-12-02' };
const RANGE = { from: '2026-09-01', to: '2026-11-30', pulseSiteId: null };

beforeEach(() => {
  mocks.bridgeCalls = 0;
});

describe('Crew readers and a sibling at each access level', () => {
  it('reads everything from a Pulse at full access', async () => {
    mocks.access = 'full';
    expect((await readers.readPulsePaces(ORG, [JOB])).get(JOB)?.unitsPerLaborHour).toBe('12');
    expect(await readers.readLoadedRate({ orgId: ORG, userId: USER }, RATE_INPUT)).toMatchObject({
      available: true,
      loadedRateCents: 3100,
    });
    expect(await readers.readFloorJobs(ORG, 's1')).toHaveLength(1);
    expect(await readers.readIndirectShare(ORG, RANGE)).toMatchObject({ available: true });
    expect(await readers.isAppConnected(ORG, 'pulse')).toBe(true);
  });

  it('gives display reads a view only Pulse and refuses every other use', async () => {
    mocks.access = 'read_only';
    // Display: the plan's paces and the loaded rate beside it.
    expect((await readers.readPulsePaces(ORG, [JOB], 'read')).get(JOB)?.unitsPerLaborHour).toBe('12');
    expect(await readers.readLoadedRate({ orgId: ORG, userId: USER }, RATE_INPUT, 'read')).toMatchObject({
      available: true,
    });
    expect(await readers.readPulseSetup(ORG, 'read')).toMatchObject({ available: true });
    expect(await readers.isAppConnected(ORG, 'pulse', 'read')).toBe(true);
    const shown = mocks.bridgeCalls;
    // Everything else keeps the default `write` and does not touch Pulse.
    expect((await readers.readPulsePaces(ORG, [JOB])).size).toBe(0);
    expect(await readers.readLoadedRate({ orgId: ORG, userId: USER }, RATE_INPUT)).toEqual({
      available: false,
      reason: 'not_connected',
    });
    expect(await readers.readPulseSetup(ORG)).toEqual({ available: false, reason: 'not_connected' });
    expect(await readers.readFloorJobs(ORG, 's1')).toEqual([]);
    expect(await readers.readIndirectShare(ORG, RANGE)).toEqual({
      available: false,
      reason: 'not_connected',
    });
    expect(await readers.isAppConnected(ORG, 'pulse')).toBe(false);
    expect(mocks.bridgeCalls).toBe(shown);
  });

  it('reads nothing from a locked Pulse, not even for display', async () => {
    mocks.access = 'locked';
    expect((await readers.readPulsePaces(ORG, [JOB], 'read')).size).toBe(0);
    expect(await readers.readLoadedRate({ orgId: ORG, userId: USER }, RATE_INPUT, 'read')).toEqual({
      available: false,
      reason: 'not_connected',
    });
    expect(await readers.readPulseSetup(ORG, 'read')).toEqual({ available: false, reason: 'not_connected' });
    expect(await readers.isAppConnected(ORG, 'pulse', 'read')).toBe(false);
    expect(mocks.bridgeCalls).toBe(0);
  });
});

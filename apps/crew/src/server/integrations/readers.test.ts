/**
 * Fail soft (docs/crew/SPEC.md 8, 12 Phase 8): every Crew reader of a sibling app answers
 * `available: false` (or an empty list) when the app is not connected, which is the case for a
 * crew-only workspace and for a database with no sibling schemas, and when a read throws.
 * Detection itself is mocked here; `integrations.db.test.ts` runs the real thing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type State = 'connected' | 'not_set_up' | 'not_on_plan';
const mocks = vi.hoisted(() => ({
  state: 'not_set_up' as State,
  fail: false,
  executes: 0,
}));

vi.mock('./sibling', () => {
  const states = () => {
    const one = { state: mocks.state, wmsSchema: mocks.state === 'connected' ? 'wms_t_test' : null };
    return { pulse: one, projects: one, wms: one, crm: one };
  };
  const boom = async () => {
    mocks.executes += 1;
    if (mocks.fail) throw new Error('relation does not exist');
    return [];
  };
  return {
    siblingStates: vi.fn(async () => states()),
    siblingRows: vi.fn(boom),
    siblingTableExists: vi.fn(async () => mocks.state === 'connected'),
    siblingDb: { execute: vi.fn(boom) },
    logSoftFail: vi.fn(),
    wmsTableSql: vi.fn(() => {
      throw new Error('no such schema');
    }),
  };
});

const readers = await import('./readers');
const ORG = '11111111-1111-4111-8111-111111111111';
const SITE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const RANGE = { from: '2026-12-01', to: '2026-12-14' };

async function everyReader() {
  return {
    pulseSetup: await readers.readPulseSetup(ORG),
    paces: await readers.readPulsePaces(ORG, [SITE]),
    floorJobs: await readers.readFloorJobs(ORG, SITE),
    loadedRate: await readers.readLoadedRate(
      { orgId: ORG, userId: USER },
      { laborClassId: null, pulseSiteId: SITE, date: '2026-12-02' },
    ),
    indirect: await readers.readIndirectShare(ORG, { ...RANGE, pulseSiteId: null }),
    builds: await readers.readPlannedBuilds(ORG, RANGE),
    wmsSetup: await readers.readWmsSetup(ORG),
    wmsWork: await readers.readWmsWork(ORG, RANGE),
    deals: await readers.readWonDeals(ORG, RANGE),
  };
}

describe('Crew sibling readers fail soft', () => {
  beforeEach(() => {
    mocks.fail = false;
    mocks.executes = 0;
  });

  it.each<State>(['not_on_plan', 'not_set_up'])(
    'answer not connected and read nothing when the app is %s',
    async (state) => {
      mocks.state = state;
      const out = await everyReader();
      for (const key of [
        'pulseSetup',
        'loadedRate',
        'indirect',
        'builds',
        'wmsSetup',
        'wmsWork',
        'deals',
      ] as const) {
        expect(out[key]).toEqual({ available: false, reason: 'not_connected' });
      }
      expect(out.paces.size).toBe(0);
      expect(out.floorJobs).toEqual([]);
      expect(mocks.executes).toBe(0);
    },
  );

  it('never throws when a connected app fails mid read', async () => {
    mocks.state = 'connected';
    mocks.fail = true;
    const out = await everyReader();
    for (const key of [
      'pulseSetup',
      'loadedRate',
      'indirect',
      'builds',
      'wmsSetup',
      'wmsWork',
      'deals',
    ] as const) {
      expect(out[key].available).toBe(false);
    }
    expect(out.paces.size).toBe(0);
    expect(out.floorJobs).toEqual([]);
  });
});

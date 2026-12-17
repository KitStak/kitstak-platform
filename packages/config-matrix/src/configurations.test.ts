import { describe, expect, it } from 'vitest';
import { MODULES } from '@kitstak/entitlements';
import { CROSS_APP_CAPABILITIES } from './capabilities';
import {
  APP_SETS,
  LOCKED_ROWS,
  PAIRWISE_ROWS,
  RELEASE_SET,
  VIEW_ONLY_ROWS,
  accessFor,
  accessVectors,
  allStatePairs,
  appSetId,
  appsInMask,
  configurationById,
  maskOf,
  missingPairs,
} from './configurations';

/**
 * The "Caps on" column of CONFIGURATION_MATRIX.md section 2.6, C-00 to C-63: the number of built
 * cross-app capabilities whose apps are all in the set. Kept here so the capability list and the
 * design cannot drift apart silently.
 */
const BASELINE_CAPS_ON = [
  0, 0, 0, 4, 0, 4, 4, 12, 0, 2, 2, 8, 3, 9, 9, 19, 0, 1, 2, 7, 2, 7, 8, 17, 2, 5, 6, 13, 7, 14, 15, 26, 0, 3,
  3, 10, 2, 9, 9, 20, 4, 9, 9, 18, 9, 18, 18, 31, 2, 6, 7, 15, 6, 14, 15, 27, 8, 14, 15, 25, 15, 25, 26, 40,
];

describe('the 64 app sets', () => {
  it('are generated from MODULES as bit masks, C-00 Portal only to C-63 all six', () => {
    expect(APP_SETS).toHaveLength(64);
    expect(APP_SETS[0]).toMatchObject({ id: 'C-00', label: 'Portal only' });
    expect(APP_SETS[63]).toMatchObject({ id: 'C-63', label: 'CRM, WMS, Projects, Pulse, Crew, Ledger' });
    expect(MODULES.map((module) => maskOf([module]))).toEqual([1, 2, 4, 8, 16, 32]);
    expect(configurationById('C-05').label).toBe('CRM, Projects');
    for (const [mask, set] of APP_SETS.entries()) {
      expect(set.id).toBe(appSetId(mask));
      for (const module of MODULES)
        expect(set.states[module]).toBe(appsInMask(mask).includes(module) ? 'F' : 'A');
    }
  });

  it('have the sizes of section 2.1: 1, 6, 15, 20, 15, 6, 1', () => {
    const bySize = [0, 0, 0, 0, 0, 0, 0];
    for (let mask = 0; mask < 64; mask += 1) bySize[appsInMask(mask).length]! += 1;
    expect(bySize).toEqual([1, 6, 15, 20, 15, 6, 1]);
  });

  it('match the section 2.6 baseline plus T-11 quote eligibility for CRM with Projects', () => {
    const counted = APP_SETS.map(
      (set) =>
        CROSS_APP_CAPABILITIES.filter((cap) =>
          [cap.host, ...cap.providers].every((module) => set.states[module] === 'F'),
        ).length,
    );
    // Count app eligibility only. Enabling the workflow still requires the owner's opt-in.
    expect(CROSS_APP_CAPABILITIES.find((entry) => entry.id === 'crm.quotes.projects')).toMatchObject({
      host: 'crm',
      providers: ['projects'],
      mode: 'write',
    });
    const expected = BASELINE_CAPS_ON.map((n, mask) => n + Number((mask & 5) === 5)); // CRM 1 + Projects 4
    expect(counted).toEqual(expected);
    expect(CROSS_APP_CAPABILITIES).toHaveLength(41);
  });
});

describe('the pairwise rows', () => {
  it('cover all 240 state pairs over all 15 app pairs', () => {
    expect(allStatePairs()).toHaveLength(240);
    expect(PAIRWISE_ROWS).toHaveLength(22);
    expect(missingPairs(PAIRWISE_ROWS.map((row) => row.states))).toEqual([]);
  });

  it('would notice a row taken away', () => {
    expect(missingPairs(PAIRWISE_ROWS.slice(1).map((row) => row.states)).length).toBeGreaterThan(0);
  });
});

describe('the release set', () => {
  it('is 98 configurations with unique ids', () => {
    expect(VIEW_ONLY_ROWS).toHaveLength(6);
    expect(LOCKED_ROWS).toHaveLength(6);
    expect(RELEASE_SET).toHaveLength(98);
    expect(new Set(RELEASE_SET.map((configuration) => configuration.id)).size).toBe(98);
  });

  it('puts one app at V or L and the other five at F in the removal and revoke rows', () => {
    for (const row of [...VIEW_ONLY_ROWS, ...LOCKED_ROWS]) {
      const states = MODULES.map((module) => row.states[module]);
      expect(states.filter((state) => state === 'F')).toHaveLength(5);
      expect(row.id.startsWith(row.kind === 'view_only' ? 'V-' : 'L-')).toBe(true);
    }
  });
});

describe('the unit layer vectors', () => {
  it('are all 729 three-level vectors, each once', () => {
    const vectors = accessVectors();
    expect(vectors).toHaveLength(729);
    expect(new Set(vectors.map((vector) => MODULES.map((module) => vector[module]).join())).size).toBe(729);
  });

  it('map the four app states to the three levels the code knows', () => {
    expect([accessFor('F'), accessFor('V'), accessFor('L'), accessFor('A')]).toEqual([
      'full',
      'read_only',
      'locked',
      'locked',
    ]);
  });
});

describe('one list of apps (AF-14)', () => {
  it('MODULES of @kitstak/entitlements is the list the database check allows, in its order', async () => {
    const { ENTITLEMENT_MODULES } = await import('@kitstak/db/schema');
    expect([...MODULES]).toEqual([...ENTITLEMENT_MODULES]);
  });
});

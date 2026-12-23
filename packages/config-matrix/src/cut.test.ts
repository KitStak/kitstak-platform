import { describe, expect, it } from 'vitest';
import { APP_STATES, RELEASE_SET } from './configurations';
import {
  cutDatabaseConfigured,
  knownFailuresForSurfaces,
  mergeCuts,
  pairConfiguration,
  partnerCut,
} from './cut';
import type { KnownFailure } from './known-failures';

describe('partnerCut', () => {
  it('puts the host in each asked state against the partner in all four states', () => {
    const cut = partnerCut('projects', ['F', 'V'], 'pulse');
    expect(cut).toHaveLength(8);
    for (const hostState of ['F', 'V'] as const)
      for (const partnerState of APP_STATES)
        expect(
          cut.some((row) => row.states.projects === hostState && row.states.pulse === partnerState),
          `Projects ${hostState}, Pulse ${partnerState}`,
        ).toBe(true);
  });

  it('takes its rows from the release set, in its order, so the nightly reads them too', () => {
    const cut = partnerCut('projects', ['F'], 'wms');
    expect(cut.map((row) => row.id)).toEqual(['C-04', 'C-06', 'P-06', 'P-11']);
    for (const row of cut) expect(RELEASE_SET).toContain(row);
    expect(pairConfiguration('projects', 'F', 'wms', 'A').id).toBe('C-04');
  });

  it('refuses a pair of one app', () => {
    expect(() => partnerCut('pulse', ['F'], 'pulse')).toThrow('two apps');
  });
});

describe('mergeCuts', () => {
  it('keeps each configuration once, in the order of the release set', () => {
    const wms = partnerCut('projects', ['F'], 'wms');
    const crew = partnerCut('projects', ['F'], 'crew');
    const merged = mergeCuts(crew, wms, wms);
    expect(new Set(merged).size).toBe(merged.length);
    expect(new Set(merged)).toEqual(new Set([...wms, ...crew]));
    const order = merged.map((row) => RELEASE_SET.indexOf(row));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe('knownFailuresForSurfaces', () => {
  const entry = (id: string, app: KnownFailure['app'], surface: string | string[]): KnownFailure => ({
    id,
    finding: 'AF-0',
    fix: 'F-0',
    app,
    surface,
    expected: ['on'],
    actual: ['off'],
    why: 'test entry',
  });

  it('keeps only the entries of the app that name nothing outside the cut', () => {
    const known = [
      entry('inside', 'projects', 'fallback:a'),
      entry('both', 'projects', ['fallback:a', 'gate']),
      entry('outside', 'projects', 'gate'),
      entry('other app', 'ledger', 'fallback:a'),
    ];
    expect(knownFailuresForSurfaces('projects', ['fallback:a'], known).map((item) => item.id)).toEqual([
      'inside',
    ]);
  });
});

describe('cutDatabaseConfigured', () => {
  it('runs with DATABASE_URL, skips without it locally and refuses without it in CI', () => {
    expect(cutDatabaseConfigured({ DATABASE_URL: 'postgres://localhost/test', CI: 'true' })).toBe(true);
    expect(cutDatabaseConfigured({})).toBe(false);
    expect(cutDatabaseConfigured({ DATABASE_URL: ' ' })).toBe(false);
    expect(() => cutDatabaseConfigured({ CI: 'true' })).toThrow('DATABASE_URL');
    expect(() => cutDatabaseConfigured({ REQUIRE_DB: '1' })).toThrow('DATABASE_URL');
  });
});

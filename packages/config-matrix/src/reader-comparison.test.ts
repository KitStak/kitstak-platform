import { expect, it } from 'vitest';
import { ROLE_APPS } from '@kitstak/db/member-roles';
import { RELEASE_SET } from './configurations';
import { compareReaders } from './reader-comparison';
import { countResults, type MatrixResult } from './results';

function report(core = false) {
  const results: MatrixResult[] = RELEASE_SET.flatMap(({ id, kind, states }) =>
    [
      'launcher',
      'search',
      'search.disable-and-restore',
      'search.billing-only',
      'search.records',
      'search.warehouse-without-profile',
      'launcher.warehouse-without-profile',
      'search.suspended',
      'masters.linked',
    ].map((surface) => ({
      app: 'portal' as const,
      configuration: id,
      kind,
      states,
      surface,
      actual: 'on',
      expected: 'on',
      status: 'pass' as const,
      knownFailure: null,
      fix: null,
    })),
  );
  return {
    app: 'portal' as const,
    layer: 'server',
    revision: 'abc',
    coreReaders: core ? [...ROLE_APPS] : [],
    results,
    counts: countResults(results),
  };
}
it('matches the same checks in a different order', () => {
  const core = report(true);
  core.results.reverse();
  expect(compareReaders('portal', 'abc', report(), core).configurations).toBe(98);
});
it('rejects stripped reader flags, stale revisions and changed expectations', () => {
  expect(() => compareReaders('portal', 'abc', report(), report())).toThrow();
  expect(() => compareReaders('portal', 'abc', report(), { ...report(true), revision: 'older' })).toThrow();
  const core = report(true);
  core.results[0] = { ...core.results[0]!, expected: 'off', actual: 'off' };
  expect(() => compareReaders('portal', 'abc', report(), core)).toThrow();
});
it('rejects identical omissions and duplicates in both runs even with matching totals', () => {
  for (const duplicate of [false, true]) {
    const legacy = report();
    if (duplicate) legacy.results[0] = legacy.results[1]!;
    else legacy.results.shift();
    legacy.counts = countResults(legacy.results);
    expect(() => compareReaders('portal', 'abc', legacy, { ...legacy, coreReaders: ROLE_APPS })).toThrow();
  }
});
it('rejects an entire surface disappearing from every plan in both runs', () => {
  const legacy = report();
  legacy.results = legacy.results.filter((r) => r.surface !== 'launcher');
  legacy.counts = countResults(legacy.results);
  expect(() => compareReaders('portal', 'abc', legacy, { ...legacy, coreReaders: ROLE_APPS })).toThrow();
});

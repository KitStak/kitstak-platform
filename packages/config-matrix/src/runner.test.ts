import { describe, expect, it } from 'vitest';
import { configurationById } from './configurations';
import { KNOWN_FAILURES, providerViewOnly, type KnownFailure } from './known-failures';
import { NOT_APPLICABLE } from './oracle';
import type { MatrixResult } from './results';
import { classify, staleKnownFailures } from './runner';

const P02 = configurationById('P-02').states; // WMS and Projects view only
const C63 = configurationById('C-63').states;

const HIDES_VIEW_ONLY: KnownFailure = {
  id: 'AF-18-ledger',
  finding: 'AF-18',
  fix: 'F-127',
  app: 'ledger',
  surface: ['cap:ledger.wms.purchase_orders'],
  expected: ['on', 'read_only'],
  actual: ['off'],
  when: providerViewOnly,
  why: 'hides the card of a view only sibling',
};

function result(partial: Partial<MatrixResult>): MatrixResult {
  return {
    configuration: 'P-02',
    kind: 'pairwise',
    states: P02,
    app: 'ledger',
    surface: 'cap:ledger.wms.purchase_orders',
    expected: 'on',
    actual: 'off',
    status: 'known_failure',
    knownFailure: 'AF-18-ledger',
    fix: 'F-127',
    ...partial,
  };
}

describe('classify', () => {
  it('passes an equal answer and skips one that does not apply', () => {
    expect(classify('ledger', 'gate', 'full', 'full', C63, []).status).toBe('pass');
    expect(classify('ledger', 'cap:x', NOT_APPLICABLE, 'off', C63, []).status).toBe('not_applicable');
  });

  it('applies a known failure only to the wrong answer it describes', () => {
    const surface = 'cap:ledger.wms.purchase_orders';
    expect(classify('ledger', surface, 'on', 'off', P02, [HIDES_VIEW_ONLY])).toMatchObject({
      status: 'known_failure',
    });
    // The provider is full here, so hiding the card is a new failure, not AF-18.
    expect(classify('ledger', surface, 'on', 'off', C63, [HIDES_VIEW_ONLY]).status).toBe('fail');
    // A different wrong answer on the same surface is a new failure.
    expect(classify('ledger', surface, 'off', 'on', P02, [HIDES_VIEW_ONLY]).status).toBe('fail');
    expect(classify('crm', surface, 'on', 'off', P02, [HIDES_VIEW_ONLY]).status).toBe('fail');
  });

  it('never covers a surface the entry does not name', () => {
    // A new Ledger capability with the same wrong answer is a new failure.
    expect(classify('ledger', 'cap:ledger.wms.receipts', 'on', 'off', P02, [HIDES_VIEW_ONLY]).status).toBe(
      'fail',
    );
  });
});

describe('staleKnownFailures', () => {
  it('stays quiet while the failure still happens', () => {
    expect(staleKnownFailures('ledger', [result({})], [HIDES_VIEW_ONLY])).toEqual([]);
  });

  it('names an entry whose every case now passes', () => {
    const fixed = result({ actual: 'on', status: 'pass', knownFailure: null, fix: null });
    expect(staleKnownFailures('ledger', [fixed], [HIDES_VIEW_ONLY])).toEqual([
      { entry: HIDES_VIEW_ONLY, surface: 'cap:ledger.wms.purchase_orders', cases: 1, reason: 'passes' },
    ]);
  });

  it('ignores cases the entry does not apply to', () => {
    const fullProvider = result({
      configuration: 'C-63',
      states: C63,
      actual: 'on',
      status: 'pass',
      knownFailure: null,
    });
    expect(staleKnownFailures('ledger', [fullProvider, result({})], [HIDES_VIEW_ONLY])).toEqual([]);
  });

  it('names a surface that no check reads any more', () => {
    const renamed = result({
      surface: 'cap:ledger.wms.purchase_orders_v2',
      status: 'fail',
      knownFailure: null,
    });
    expect(staleKnownFailures('ledger', [renamed], [HIDES_VIEW_ONLY])).toEqual([
      { entry: HIDES_VIEW_ONLY, surface: 'cap:ledger.wms.purchase_orders', cases: 0, reason: 'no_cases' },
    ]);
    expect(staleKnownFailures('ledger', [], [HIDES_VIEW_ONLY])).toHaveLength(1);
  });

  it('names a surface whose condition never holds', () => {
    // Only full providers: the entry applies to no case at all.
    const onlyFull = result({
      configuration: 'C-63',
      states: C63,
      actual: 'on',
      status: 'pass',
      knownFailure: null,
    });
    expect(staleKnownFailures('ledger', [onlyFull], [HIDES_VIEW_ONLY])).toEqual([
      { entry: HIDES_VIEW_ONLY, surface: 'cap:ledger.wms.purchase_orders', cases: 0, reason: 'no_cases' },
    ]);
  });

  it('checks each named surface on its own', () => {
    const two: KnownFailure = {
      ...HIDES_VIEW_ONLY,
      surface: ['cap:ledger.wms.purchase_orders', 'cap:ledger.crew.agency_hours'],
    };
    const fixedHours = result({
      surface: 'cap:ledger.crew.agency_hours',
      states: configurationById('V-crew').states,
      configuration: 'V-crew',
      actual: 'on',
      status: 'pass',
      knownFailure: null,
    });
    expect(staleKnownFailures('ledger', [result({}), fixedHours], [two])).toEqual([
      { entry: two, surface: 'cap:ledger.crew.agency_hours', cases: 1, reason: 'passes' },
    ]);
  });
});

describe('KNOWN_FAILURES', () => {
  it('has unique ids and names every surface (no patterns)', () => {
    const ids = KNOWN_FAILURES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of KNOWN_FAILURES) {
      const surfaces = typeof entry.surface === 'string' ? [entry.surface] : entry.surface;
      expect(surfaces.length, entry.id).toBeGreaterThan(0);
      for (const surface of surfaces) expect(surface, entry.id).toMatch(/^[a-z]+(\.[a-z]+)?$|^cap:[a-z._]+$/);
    }
  });
});

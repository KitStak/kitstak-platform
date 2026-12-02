import { describe, expect, it } from 'vitest';
import { GENERAL_HINTS, HINT_COUNT, buildSearchHints } from './search-hints';

/** A repeatable stand in for Math.random. */
function seeded(seed = 7): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

describe('buildSearchHints', () => {
  it('uses only the general questions when the organization has no names yet', () => {
    const hints = buildSearchHints({ customers: [], jobTypes: [] }, seeded());
    expect(hints.length).toBe(GENERAL_HINTS.length);
    for (const hint of hints) expect(GENERAL_HINTS).toContain(hint);
  });

  it('fills the questions with the organization customer and job type names', () => {
    const hints = buildSearchHints({ customers: ['Acme Foods'], jobTypes: ['Pick and pack'] }, seeded());
    expect(hints).toHaveLength(HINT_COUNT);
    expect(hints.some((hint) => hint.includes('Acme Foods') && hint.includes('Pick and pack'))).toBe(true);
    for (const hint of hints) {
      expect(hint).not.toMatch(/[{}]/);
      expect(hint.endsWith('?')).toBe(true);
    }
  });

  it('never asks about a job type when there are only customers', () => {
    const hints = buildSearchHints({ customers: ['Acme Foods'], jobTypes: [] }, seeded(3));
    expect(hints.some((hint) => hint.includes('Acme Foods'))).toBe(true);
    for (const hint of hints) expect(hint).not.toMatch(/\{|\s{2}| jobs did we run for/);
  });

  it('skips blank, repeated and very long names', () => {
    const long = 'A customer name that is far too long to fit';
    const hints = buildSearchHints({ customers: ['  ', long, 'Bolt', 'bolt'], jobTypes: [] }, seeded(11));
    expect(hints.join(' ')).not.toContain(long);
    expect(hints.some((hint) => hint.includes('Bolt'))).toBe(true);
  });

  it('has no repeats', () => {
    const hints = buildSearchHints({ customers: ['Acme', 'Bolt', 'Crane'], jobTypes: ['Kitting', 'Labeling'] }, seeded(5));
    expect(new Set(hints).size).toBe(hints.length);
  });
});

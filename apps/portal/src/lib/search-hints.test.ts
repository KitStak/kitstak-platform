import { describe, expect, it } from 'vitest';
import { GENERAL_HINTS, HINT_COUNT, MAX_NAMED_HINTS, buildSearchHints } from './search-hints';
import { MIN_RECORD_QUERY_LENGTH, normalizeQuery, recordQuery } from './search/query';
import { APP_PAGES } from './search/pages';

/** A repeatable stand in for Math.random. */
function seeded(seed = 7): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

describe('buildSearchHints', () => {
  it('uses only the general examples when the organization has no names yet', () => {
    const hints = buildSearchHints({ customers: [] }, seeded());
    expect(hints.length).toBe(Math.min(HINT_COUNT, GENERAL_HINTS.length));
    for (const hint of hints) expect(GENERAL_HINTS).toContain(hint);
  });

  it('shows a customer name exactly as it can be typed', () => {
    const hints = buildSearchHints({ customers: ['Acme Foods'] }, seeded());
    expect(hints).toContain('Acme Foods');
  });

  it('never shows a question or a sentence around the name', () => {
    const hints = buildSearchHints({ customers: ['Acme Foods', 'Bolt', 'Crane Co'] }, seeded(3));
    for (const hint of hints) {
      expect(hint).not.toMatch(/[{}?]/);
      expect(hint.split(' ').length).toBeLessThanOrEqual(4);
    }
  });

  it('mixes customer names with general examples, however many customers there are', () => {
    const customers = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);
    const hints = buildSearchHints({ customers }, seeded(9));
    expect(hints).toHaveLength(HINT_COUNT);
    expect(hints.filter((hint) => customers.includes(hint))).toHaveLength(MAX_NAMED_HINTS);
    expect(hints.some((hint) => GENERAL_HINTS.includes(hint))).toBe(true);
  });

  it('skips blank, repeated, very long and too short names', () => {
    const long = 'A customer name that is far too long to fit';
    const hints = buildSearchHints({ customers: ['  ', long, 'Bolt', 'bolt', 'AB'] }, seeded(11));
    expect(hints).not.toContain(long);
    expect(hints).not.toContain('AB');
    expect(hints.filter((hint) => hint.toLowerCase() === 'bolt')).toEqual(['Bolt']);
  });

  it('has no repeats, also when a customer is named like a general example', () => {
    const hints = buildSearchHints(
      { customers: ['Acme', 'Bolt', GENERAL_HINTS[0]!.toUpperCase()] },
      seeded(5),
    );
    expect(new Set(hints.map((hint) => hint.toLowerCase())).size).toBe(hints.length);
  });
});

describe('GENERAL_HINTS', () => {
  it('are long enough to search records with, and survive cleaning unchanged', () => {
    for (const hint of GENERAL_HINTS) {
      expect(hint.length).toBeGreaterThanOrEqual(MIN_RECORD_QUERY_LENGTH);
      expect(recordQuery(hint)).toBe(normalizeQuery(hint));
    }
  });

  it('each name a page the search knows, so typing one finds it', () => {
    const known = APP_PAGES.flatMap((page) => [page.title, ...(page.keywords ?? [])]).map((text) =>
      text.toLowerCase(),
    );
    for (const hint of GENERAL_HINTS) {
      expect(known.some((text) => text.includes(hint.toLowerCase()))).toBe(true);
    }
  });
});

it('does not suggest hidden destinations', () => {
  expect(buildSearchHints({ customers: [] }, seeded(), [])).toEqual(['Your account']);
  expect([...buildSearchHints({ customers: [] }, seeded(), ['crew'])].sort()).toEqual([
    'Schedule',
    'Your account',
  ]);
});

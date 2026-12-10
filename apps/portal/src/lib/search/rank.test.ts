import { describe, expect, test } from 'vitest';
import { rankResults, scoreMatch } from './rank';
import type { SearchResult } from './types';

function result(over: Partial<SearchResult> & Pick<SearchResult, 'title'>): SearchResult {
  return {
    id: over.id ?? `id-${over.title}`,
    app: over.app ?? 'pulse',
    kind: over.kind ?? 'customer',
    title: over.title,
    subtitle: over.subtitle ?? null,
    href: over.href ?? `https://pulse.test/${encodeURIComponent(over.title)}`,
    ...(over.keywords ? { keywords: over.keywords } : {}),
  };
}

describe('scoreMatch', () => {
  test('an exact title beats a title that starts with the query', () => {
    expect(scoreMatch(result({ title: 'Mahco' }), 'mahco')).toBeGreaterThan(
      scoreMatch(result({ title: 'Mahco Inc' }), 'mahco'),
    );
  });

  test('a title that starts with the query beats a later word that starts with it', () => {
    expect(scoreMatch(result({ title: 'Mahco Inc' }), 'mah')).toBeGreaterThan(
      scoreMatch(result({ title: 'Acme Mahco' }), 'mah'),
    );
  });

  test('a word start beats a match in the middle of a word', () => {
    expect(scoreMatch(result({ title: 'Acme Mahco' }), 'mah')).toBeGreaterThan(
      scoreMatch(result({ title: 'Yamaha' }), 'mah'),
    );
  });

  test('a title match beats a subtitle match', () => {
    expect(scoreMatch(result({ title: 'Yamaha' }), 'mah')).toBeGreaterThan(
      scoreMatch(result({ title: 'Order 1042', subtitle: 'Mahco Inc' }), 'mah'),
    );
  });

  test('matches on the subtitle and on keywords', () => {
    expect(scoreMatch(result({ title: 'Order 1042', subtitle: 'Mahco Inc' }), 'mahco')).toBeGreaterThan(0);
    expect(scoreMatch(result({ title: 'Profit', keywords: ['margin'] }), 'margin')).toBeGreaterThan(0);
  });

  test('every word has to be found somewhere, in any order', () => {
    const order = result({ title: 'Order 1042', subtitle: 'Mahco Inc' });
    expect(scoreMatch(order, 'mahco 1042')).toBeGreaterThan(0);
    expect(scoreMatch(order, 'mahco 9999')).toBe(0);
  });

  test('ignores case', () => {
    expect(scoreMatch(result({ title: 'MAHCO' }), 'mahco')).toBe(
      scoreMatch(result({ title: 'mahco' }), 'MAHCO'),
    );
  });

  test('no match scores zero', () => {
    expect(scoreMatch(result({ title: 'Acme' }), 'mahco')).toBe(0);
  });
});

describe('rankResults', () => {
  test('puts the best match first and drops rows that do not match', () => {
    const ranked = rankResults(
      [
        result({ title: 'Yamaha' }),
        result({ title: 'Mahco Inc' }),
        result({ title: 'Acme' }),
        result({ title: 'Mahco' }),
      ],
      'mahco',
      10,
    );
    expect(ranked.map((row) => row.title)).toEqual(['Mahco', 'Mahco Inc']);
  });

  test('keeps at most the limit', () => {
    const many = Array.from({ length: 30 }, (_, index) => result({ title: `Mahco ${index}` }));
    expect(rankResults(many, 'mahco', 8)).toHaveLength(8);
  });

  test('shows a record once when two sources return the same link', () => {
    const ranked = rankResults(
      [
        result({ title: 'Mahco', href: 'https://x.test/a' }),
        result({ title: 'Mahco', href: 'https://x.test/a' }),
      ],
      'mahco',
      10,
    );
    expect(ranked).toHaveLength(1);
  });

  test('on a tie, pages and customers come before other kinds, then by title', () => {
    const ranked = rankResults(
      [
        result({ title: 'Mahco', kind: 'order', href: 'https://x.test/1' }),
        result({ title: 'Mahco', kind: 'customer', href: 'https://x.test/2' }),
      ],
      'mahco',
      10,
    );
    expect(ranked.map((row) => row.kind)).toEqual(['customer', 'order']);
  });

  test('one kind cannot fill the whole list', () => {
    const orders = Array.from({ length: 20 }, (_, index) =>
      result({ title: `Mahco order ${index}`, kind: 'order' }),
    );
    const customer = result({ title: 'Zeta Mahco', kind: 'customer' });
    const ranked = rankResults([...orders, customer], 'mahco', 8);
    expect(ranked.some((row) => row.kind === 'customer')).toBe(true);
  });
});

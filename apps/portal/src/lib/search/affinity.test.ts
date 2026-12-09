import { describe, expect, test } from 'vitest';
import {
  HALF_LIFE_DAYS,
  MAX_RECORD_BOOST,
  SHORTCUT_BOOST,
  frecency,
  homeLists,
  withAffinity,
  type PickStat,
  type RememberedRow,
} from './affinity';
import { rankResults } from './rank';
import type { SearchResult } from './types';

const NOW = new Date('2026-12-02T12:00:00Z');
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);

function row(title: string, over: Partial<SearchResult> = {}): SearchResult {
  return {
    id: title,
    app: 'pulse',
    kind: 'customer',
    title,
    subtitle: null,
    href: `https://pulse.test/${title}`,
    ...over,
  };
}
function pick(href: string, over: Partial<PickStat> = {}): PickStat {
  return { href, kind: 'customer', pickCount: 1, lastPickedAt: NOW, ...over };
}

describe('frecency', () => {
  test('a pick today counts in full and one a half life ago counts half', () => {
    expect(frecency(pick('a', { pickCount: 4 }), NOW)).toBe(4);
    expect(frecency(pick('a', { pickCount: 4, lastPickedAt: daysAgo(HALF_LIFE_DAYS) }), NOW)).toBeCloseTo(2);
  });

  test('a pick dated in the future counts as today', () => {
    expect(frecency(pick('a', { lastPickedAt: daysAgo(-3) }), NOW)).toBe(1);
  });
});

describe('withAffinity', () => {
  test('leaves rows alone when nothing was ever opened', () => {
    const rows = [row('Mahco')];
    expect(withAffinity(rows, [], NOW)).toBe(rows);
  });

  test('boosts a record that was opened, more the more often', () => {
    const [once] = withAffinity([row('Mahco')], [pick('https://pulse.test/Mahco')], NOW);
    const [often] = withAffinity([row('Mahco')], [pick('https://pulse.test/Mahco', { pickCount: 6 })], NOW);

    expect(once?.boost).toBeGreaterThan(0);
    expect(often?.boost).toBeGreaterThan(once?.boost ?? 0);
  });

  test('the record boost is capped', () => {
    const [heavy] = withAffinity(
      [row('Mahco', { kind: 'job' })],
      [pick('https://pulse.test/Mahco', { kind: 'job', pickCount: 10_000 })],
      NOW,
    );
    expect(heavy?.boost).toBeLessThanOrEqual(MAX_RECORD_BOOST + 15);
  });

  test('a record opened long ago is boosted less than one opened today', () => {
    const [old] = withAffinity(
      [row('Mahco')],
      [pick('https://pulse.test/Mahco', { lastPickedAt: daysAgo(60) })],
      NOW,
    );
    const [fresh] = withAffinity([row('Mahco')], [pick('https://pulse.test/Mahco')], NOW);
    expect(fresh?.boost).toBeGreaterThan(old?.boost ?? 0);
  });

  test('a kind the person mostly opens lifts other rows of that kind a little', () => {
    const picks = [pick('https://wms.test/o1', { kind: 'order', pickCount: 8 })];
    const [order, customer] = withAffinity(
      [row('Order 9', { kind: 'order', href: 'https://wms.test/o9' }), row('Customer 9')],
      picks,
      NOW,
    );
    expect(order?.boost).toBeGreaterThan(0);
    expect(customer?.boost).toBeUndefined();
  });
});

describe('rankResults with a boost', () => {
  test('the record the person always opens comes before an equal match', () => {
    const rows = withAffinity(
      [row('Mahco East'), row('Mahco West')],
      [pick('https://pulse.test/Mahco West', { pickCount: 5 })],
      NOW,
    );
    expect(rankResults(rows, 'mahco', 10).map((r) => r.title)).toEqual(['Mahco West', 'Mahco East']);
  });

  test('a boost never shows a row that does not match the text', () => {
    const rows = withAffinity([row('Acme')], [pick('https://pulse.test/Acme', { pickCount: 50 })], NOW);
    expect(rankResults(rows, 'mahco', 10)).toEqual([]);
  });

  test('an exact name still beats a boosted partial match', () => {
    const rows = withAffinity(
      [row('Mahco'), row('Mahco Holdings')],
      [pick('https://pulse.test/Mahco Holdings', { pickCount: 3 })],
      NOW,
    );
    expect(rankResults(rows, 'mahco', 10)[0]?.title).toBe('Mahco');
  });
});

describe('shortcuts', () => {
  test('a record always opened after this text comes first, even over an exact name', () => {
    const rows = withAffinity(
      [row('Acme'), row('Acme Holdings')],
      [],
      NOW,
      new Set(['https://pulse.test/Acme Holdings']),
    );
    expect(rankResults(rows, 'acme', 10).map((r) => r.title)).toEqual(['Acme Holdings', 'Acme']);
    expect(rows[1]?.boost).toBeGreaterThanOrEqual(SHORTCUT_BOOST);
  });

  test('a shortcut never shows a row that does not match the text', () => {
    const rows = withAffinity([row('Zed')], [], NOW, new Set(['https://pulse.test/Zed']));
    expect(rankResults(rows, 'acme', 10)).toEqual([]);
  });
});

describe('homeLists', () => {
  const remembered = (title: string, pickCount: number, days: number): RememberedRow => ({
    result: row(title),
    stat: pick(`https://pulse.test/${title}`, { pickCount, lastPickedAt: daysAgo(days) }),
  });
  const titles = (rows: readonly SearchResult[]) => rows.map((r) => r.title);

  test('Recent is the newest rows first, up to the limit', () => {
    const lists = homeLists(
      [remembered('Old', 1, 9), remembered('New', 1, 0), remembered('Mid', 1, 3)],
      NOW,
      { recent: 2, suggested: 5 },
    );
    expect(titles(lists.recent)).toEqual(['New', 'Mid']);
  });

  test('Suggested is habits not already in Recent, strongest first', () => {
    const rows = [
      remembered('Today', 9, 0),
      remembered('Habit', 8, 2),
      remembered('Faded', 9, 60),
      remembered('Once', 1, 1),
    ];
    const lists = homeLists(rows, NOW, { recent: 1, suggested: 5 });
    expect(titles(lists.recent)).toEqual(['Today']);
    expect(titles(lists.suggested)).toEqual(['Habit', 'Faded']);
  });

  test('a row opened once is never suggested', () => {
    expect(homeLists([remembered('Once', 1, 1)], NOW, { recent: 0, suggested: 5 }).suggested).toEqual([]);
  });

  test('nothing remembered gives two empty lists', () => {
    expect(homeLists([], NOW, { recent: 5, suggested: 5 })).toEqual({ recent: [], suggested: [] });
  });
});

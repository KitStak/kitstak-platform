import { describe, expect, it } from 'vitest';
import { hasRanking, hasTrend, visibleChips, worthACard } from './noise';

describe('visibleChips', () => {
  const chips = [
    { id: 'losing', count: 0 },
    { id: 'at_risk', count: 2 },
    { id: 'on_track', count: 0 },
  ];

  it('leaves out chips at zero', () => {
    expect(visibleChips(chips).map((chip) => chip.id)).toEqual(['at_risk']);
  });

  it('keeps the active filter at zero, so it can be turned off', () => {
    expect(visibleChips(chips, ['losing']).map((chip) => chip.id)).toEqual(['losing', 'at_risk']);
  });

  it('is empty when every chip is at zero, so the row is not drawn', () => {
    expect(visibleChips([{ id: 'a', count: 0 }])).toEqual([]);
  });
});

describe('hasTrend and hasRanking', () => {
  it('need two points', () => {
    expect(hasTrend([])).toBe(false);
    expect(hasTrend([5])).toBe(false);
    expect(hasTrend([5, null, undefined])).toBe(false);
    expect(hasTrend([5, 0])).toBe(true);
    expect(hasRanking(['only one'])).toBe(false);
    expect(hasRanking(['one', 'two'])).toBe(true);
  });
});

describe('worthACard', () => {
  it('says no to nothing yet and to zero', () => {
    for (const value of [null, undefined, '', 0, '0.00', BigInt(0), 'not a number'])
      expect(worthACard(value), String(value)).toBe(false);
  });

  it('says yes to a number, a loss too', () => {
    for (const value of [1, -5, '0.25', BigInt(12)]) expect(worthACard(value), String(value)).toBe(true);
  });
});

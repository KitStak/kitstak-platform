import { describe, expect, it } from 'vitest';
import { compareRank, rankAfter, rankBefore, rankBetween, rankForIndex, ranksBetween } from './rank';

describe('rank', () => {
  it('appends and prepends in order', () => {
    const a = rankAfter(null);
    const b = rankAfter(a);
    const z = rankBefore(a);
    expect(compareRank(z, a)).toBe(-1);
    expect(compareRank(a, b)).toBe(-1);
  });

  it('finds a key strictly between two neighbours', () => {
    const [a, b] = ranksBetween(2);
    const mid = rankBetween(a, b);
    expect(compareRank(a, mid)).toBe(-1);
    expect(compareRank(mid, b)).toBe(-1);
  });

  it('survives many inserts at the same spot', () => {
    let lo = rankAfter(null);
    const hi = rankAfter(lo);
    for (let i = 0; i < 200; i += 1) {
      const next = rankBetween(lo, hi);
      expect(compareRank(lo, next)).toBe(-1);
      expect(compareRank(next, hi)).toBe(-1);
      lo = next;
    }
  });

  it('recovers from out-of-order neighbours', () => {
    const [a, b] = ranksBetween(2);
    const r = rankBetween(b, a);
    expect(compareRank(b, r)).toBe(-1);
  });

  it('computes a drop rank for any index', () => {
    const ranks = ranksBetween(3);
    expect(compareRank(rankForIndex(ranks, 0), ranks[0])).toBe(-1);
    const middle = rankForIndex(ranks, 1);
    expect(compareRank(ranks[0], middle)).toBe(-1);
    expect(compareRank(middle, ranks[1])).toBe(-1);
    expect(compareRank(ranks[2], rankForIndex(ranks, 99))).toBe(-1);
  });

  it('spreads N keys in sorted order', () => {
    const keys = ranksBetween(10);
    expect([...keys].sort(compareRank)).toEqual(keys);
    expect(new Set(keys).size).toBe(10);
  });

  // Rows written outside the app (production DUDE tasks hold 'z00023') are not valid
  // fractional-indexing keys. New ranks next to them must still work and still sort after them.
  describe('next to a rank that is not a valid key', () => {
    const bad = ['z00023', 'z1', 'a10', 'A0'];

    it.each(bad)('appends after %s', (key) => {
      const next = rankAfter(key);
      expect(compareRank(key, next)).toBe(-1);
      expect(compareRank(next, rankAfter(next))).toBe(-1);
    });

    it.each(bad)('spreads several keys after %s', (key) => {
      const keys = ranksBetween(3, key, null);
      expect(keys).toHaveLength(3);
      expect(compareRank(key, keys[0]!)).toBe(-1);
      expect([...keys].sort(compareRank)).toEqual(keys);
    });

    it('places a key before z00023', () => {
      expect(compareRank(rankBefore('z00023'), 'z00023')).toBe(-1);
    });

    it('finds a key between a valid and an invalid neighbour', () => {
      const between = rankBetween('a0', 'z00023');
      expect(compareRank('a0', between)).toBe(-1);
      expect(compareRank(between, 'z00023')).toBe(-1);
    });
  });
});

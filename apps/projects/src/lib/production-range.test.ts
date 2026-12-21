import { describe, expect, it } from 'vitest';
import { MAX_RANGE_DAYS, rangeQuery, resolveRange } from './production-range';

const today = '2026-12-10'; // a Thursday

describe('resolveRange', () => {
  it('resolves today, this week, the next 14 days and this month', () => {
    expect(resolveRange('today', today)).toEqual({ kind: 'today', from: today, to: today });
    expect(resolveRange('week', today)).toEqual({ kind: 'week', from: '2026-12-07', to: '2026-12-13' });
    expect(resolveRange('14d', today)).toEqual({ kind: '14d', from: today, to: '2026-12-23' });
    expect(resolveRange('month', today)).toEqual({ kind: 'month', from: '2026-12-01', to: '2026-12-31' });
    expect(resolveRange(undefined, today).kind).toBe('week');
  });

  it('keeps a good custom range and caps a long one', () => {
    expect(resolveRange('custom', today, '2026-11-01', '2026-11-15')).toEqual({
      kind: 'custom',
      from: '2026-11-01',
      to: '2026-11-15',
    });
    const long = resolveRange('custom', today, '2026-01-01', '2026-12-31');
    expect(long.to).toBe('2026-04-02');
    expect(MAX_RANGE_DAYS).toBe(92);
  });

  it('falls back to this week for a bad custom range', () => {
    expect(resolveRange('custom', today, '2026-12-20', '2026-12-01').kind).toBe('week');
    expect(resolveRange('custom', today, 'soon', '2026-12-01').kind).toBe('week');
    expect(resolveRange('custom', today).kind).toBe('week');
  });

  it('writes the query string the page and the API read', () => {
    expect(rangeQuery({ kind: '14d', from: today, to: today })).toBe('range=14d');
    expect(rangeQuery({ kind: 'custom', from: '2026-11-01', to: '2026-11-15' })).toBe(
      'range=custom&from=2026-11-01&to=2026-11-15',
    );
  });
});

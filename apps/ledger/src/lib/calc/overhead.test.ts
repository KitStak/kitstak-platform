import { describe, expect, it } from 'vitest';
import {
  averageMonths,
  monthlyCents,
  overheadMonths,
  overheadRows,
  overheadTotals,
  pulseRepeatFlag,
} from './overhead';

const B = (value: number) => BigInt(value);

describe('overhead months', () => {
  it('lists 13 months newest first, across a year end', () => {
    const months = overheadMonths('2026-02');
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2026-02');
    expect(months[1]).toBe('2026-01');
    expect(months[2]).toBe('2025-12');
    expect(months[12]).toBe('2025-02');
  });

  it('averages the newest 3 months that have ended, never the month still running', () => {
    expect(averageMonths(overheadMonths('2026-12'), '2026-12')).toEqual(['2026-11', '2026-10', '2026-09']);
    expect(averageMonths(overheadMonths('2026-10'), '2026-12')).toEqual(['2026-10', '2026-09', '2026-08']);
    expect(averageMonths(['2026-12'], '2026-12')).toEqual([]);
  });
});

describe('overhead rows', () => {
  const months = ['2026-12', '2026-11', '2026-10', '2026-09'];
  const average = ['2026-11', '2026-10', '2026-09'];

  it('adds amounts per key and month, totals the row and averages the full months', () => {
    const rows = overheadRows(['rent', 'utilities', 'insurance'], months, average, [
      { key: 'rent', month: '2026-12', cents: B(250000) },
      { key: 'rent', month: '2026-11', cents: B(250000) },
      { key: 'rent', month: '2026-10', cents: B(250000) },
      { key: 'rent', month: '2026-09', cents: B(240000) },
      { key: 'utilities', month: '2026-11', cents: B(10001) },
      { key: 'utilities', month: '2026-11', cents: B(-1) },
      { key: 'utilities', month: '2026-10', cents: B(20000) },
      { key: 'other', month: '2026-10', cents: B(999) },
    ]);
    expect(rows.map((row) => row.key)).toEqual(['rent', 'utilities', 'insurance']);
    expect(rows[0]).toEqual({
      key: 'rent',
      byMonth: [B(250000), B(250000), B(250000), B(240000)],
      totalCents: B(990000),
      averageCents: B(246667),
    });
    expect(rows[1]).toEqual({
      key: 'utilities',
      byMonth: [B(0), B(10000), B(20000), B(0)],
      totalCents: B(30000),
      averageCents: B(10000),
    });
    expect(rows[2]!.totalCents).toBe(B(0));
    const total = overheadTotals(rows, months.length);
    expect(total.byMonth).toEqual([B(250000), B(260000), B(270000), B(240000)]);
    expect(total.totalCents).toBe(B(1020000));
    expect(total.averageCents).toBe(B(256667));
  });

  it('rounds a negative average half away from zero', () => {
    const [row] = overheadRows(
      ['other'],
      ['2026-11', '2026-10'],
      ['2026-11', '2026-10'],
      [{ key: 'other', month: '2026-11', cents: B(-3) }],
    );
    expect(row!.averageCents).toBe(B(-2));
  });
});

describe('monthly amount of a recurring bill', () => {
  it('is the run for monthly, 52 twelfths for weekly and a third for quarterly', () => {
    expect(monthlyCents({ cadence: 'monthly' }, B(250000))).toBe(B(250000));
    expect(monthlyCents({ cadence: 'weekly' }, B(10000))).toBe(B(43333));
    expect(monthlyCents({ cadence: 'quarterly' }, B(100000))).toBe(B(33333));
    expect(monthlyCents({ cadence: 'quarterly' }, B(5))).toBe(B(2));
  });
});

describe('a recurring bill run for a month Pulse already counted (F-130)', () => {
  const counted = new Map([
    ['2026-11:rent', { amountCents: '150000' }],
    ['2026-11:utilities', { amountCents: '4000' }],
    ['2026-10:insurance', { amountCents: '30000' }],
  ]);

  it('flags only the categories Pulse counted that month, in report order, with what it counted', () => {
    expect(pulseRepeatFlag('2026-11', ['utilities', 'rent', 'rent'], counted)).toEqual({
      month: '2026-11',
      categories: ['rent', 'utilities'],
      pulseCents: '154000',
    });
    expect(pulseRepeatFlag('2026-11', ['insurance'], counted)).toBeNull();
    expect(pulseRepeatFlag('2026-12', ['rent'], counted)).toBeNull();
    expect(pulseRepeatFlag('2026-11', [], counted)).toBeNull();
  });
});

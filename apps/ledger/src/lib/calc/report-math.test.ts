/** Phase 10 report math (docs/ledger/SPEC.md 7.4): CSV cents, weeks, running balances, cash by week, tax by rate, 1099. */
import { describe, expect, it } from 'vitest';
import {
  cashByWeek,
  centsCsv,
  needs1099,
  runningBalances,
  taxByRate,
  weekStart,
  weeksBetween,
} from './report-math';

const B = (n: number) => BigInt(n);

describe('centsCsv', () => {
  it('writes cents as a plain decimal with two places', () => {
    expect(centsCsv(B(123456))).toBe('1234.56');
    expect(centsCsv(B(5))).toBe('0.05');
    expect(centsCsv('-4500')).toBe('-45.00');
  });
  it('leaves zero blank only when asked', () => {
    expect(centsCsv(B(0))).toBe('0.00');
    expect(centsCsv(B(0), true)).toBe('');
  });
});

describe('weeks', () => {
  it('starts a week on Monday', () => {
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30');
    expect(weekStart('2026-12-02')).toBe('2026-11-30');
  });
  it('lists every Monday through the end', () => {
    expect(weeksBetween('2026-11-04', '2026-11-30')).toEqual([
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
      '2026-11-30',
    ]);
  });
});

describe('runningBalances', () => {
  it('adds debits and takes away credits from the opening', () => {
    const lines = [
      { debitCents: B(2500), creditCents: B(0) },
      { debitCents: B(0), creditCents: B(4000) },
      { debitCents: B(100), creditCents: B(0) },
    ];
    expect(runningBalances(B(10000), lines)).toEqual([B(12500), B(8500), B(8600)]);
  });
});

describe('cashByWeek', () => {
  it('buckets money in and out by week, keeps quiet weeks, and skips dates out of range', () => {
    const weeks = cashByWeek('2026-11-02', '2026-11-22', [
      { date: '2026-11-03', inCents: B(50000), outCents: B(0) },
      { date: '2026-11-05', inCents: B(0), outCents: B(12000) },
      { date: '2026-11-20', inCents: B(7500), outCents: B(2500) },
      { date: '2026-12-01', inCents: B(99999), outCents: B(0) },
    ]);
    expect(weeks).toEqual([
      { weekOf: '2026-11-02', inCents: B(50000), outCents: B(12000), netCents: B(38000) },
      { weekOf: '2026-11-09', inCents: B(0), outCents: B(0), netCents: B(0) },
      { weekOf: '2026-11-16', inCents: B(7500), outCents: B(2500), netCents: B(5000) },
    ]);
  });
});

describe('taxByRate', () => {
  it('totals each rate by month and for the year', () => {
    const rows = taxByRate([
      { rateId: 'tx', month: '2026-10', collectedCents: B(825), taxableCents: B(10000) },
      { rateId: 'tx', month: '2026-11', collectedCents: B(1650), taxableCents: B(20000) },
      { rateId: 'tx', month: '2026-11', collectedCents: B(-165), taxableCents: B(-2000) },
      { rateId: 'ok', month: '2026-11', collectedCents: B(450), taxableCents: B(10000) },
    ]);
    const tx = rows.find((row) => row.rateId === 'tx')!;
    expect(tx.collectedCents).toBe(B(2310));
    expect(tx.taxableCents).toBe(B(28000));
    expect(tx.months.get('2026-11')).toEqual({ collectedCents: B(1485), taxableCents: B(18000) });
    expect(rows.find((row) => row.rateId === 'ok')!.collectedCents).toBe(B(450));
  });
});

describe('needs1099', () => {
  it('uses the selected year threshold including the exact boundary', () => {
    expect(needs1099(B(59999), B(60000))).toBe(false);
    expect(needs1099(B(60000), B(60000))).toBe(true);
    expect(needs1099(B(60000), B(123456))).toBe(false);
  });
});

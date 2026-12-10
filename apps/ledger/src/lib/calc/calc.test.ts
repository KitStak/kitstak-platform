import { describe, expect, it } from 'vitest';
import { addDays, addMonthsClamped, daysBetween, formatIsoDate, isIsoDate, todayInZone } from '@/lib/dates';
import {
  documentTotals,
  lineProblem,
  quantityTimesPriceMatches,
  ratePercent,
  stampLine,
  taxByRate,
} from './invoice-math';
import {
  cadenceProblem,
  cadenceWords,
  dueRuns,
  firstRunOnOrAfter,
  nextRunAfter,
  type CadenceRule,
} from './recurring';
import { dueDateFor } from './terms';

const B = (n: number | string) => BigInt(n);

describe('invoice math: the INV-1042 worked example (4.2)', () => {
  const lines = [
    { quantity: '412', unitPrice: '18.5000', rateMillionths: null },
    { quantity: '3000', unitPrice: '2.7500', rateMillionths: null },
    { quantity: '3000', unitPrice: '0.0350', rateMillionths: 82500 },
  ];

  it('stamps 762200, 825000 and 10500 with 866 of tax on the labels', () => {
    expect(lines.map(stampLine)).toEqual([
      { amountCents: B(762200), taxCents: B(0) },
      { amountCents: B(825000), taxCents: B(0) },
      { amountCents: B(10500), taxCents: B(866) },
    ]);
  });

  it('totals 1597700 plus 866 is 1598566', () => {
    expect(documentTotals(lines.map(stampLine))).toEqual({
      subtotalCents: B(1597700),
      taxCents: B(866),
      totalCents: B(1598566),
    });
  });

  it('prints the tax per rate as the sum of its lines', () => {
    const stamped = lines.map((line) => ({
      ...stampLine(line),
      rateMillionths: line.rateMillionths,
      taxRateId: line.rateMillionths ? 'austin' : null,
      taxRateName: 'Texas: Austin 8.25%',
    }));
    expect(taxByRate(stamped)).toEqual([
      {
        taxRateId: 'austin',
        name: 'Texas: Austin 8.25%',
        rateMillionths: 82500,
        baseCents: B(10500),
        taxCents: B(866),
      },
    ]);
  });
});

describe('tax rounding per line', () => {
  it('rounds half away from zero on each line, then sums (two 0.5 cent halves make 2, not 1)', () => {
    // 10 cents at 5% is 0.5 cents: each line rounds up to 1.
    const stamped = [
      stampLine({ quantity: '1', unitPrice: '0.10', rateMillionths: 50_000 }),
      stampLine({ quantity: '1', unitPrice: '0.10', rateMillionths: 50_000 }),
    ];
    expect(stamped.map((line) => line.taxCents)).toEqual([B(1), B(1)]);
    expect(documentTotals(stamped).taxCents).toBe(B(2));
  });

  it('a negative line (a discount) has negative tax, rounded away from zero', () => {
    expect(stampLine({ quantity: '-1', unitPrice: '0.10', rateMillionths: 50_000 })).toEqual({
      amountCents: B(-10),
      taxCents: B(-1),
    });
  });

  it('a WMS amount wins over quantity times price, and the PDF knows they differ', () => {
    expect(
      stampLine({ quantity: '10', unitPrice: '1.0000', rateMillionths: null, sourceAmountCents: B(2500) })
        .amountCents,
    ).toBe(B(2500));
    expect(quantityTimesPriceMatches('10', '1.0000', B(2500))).toBe(false);
    expect(quantityTimesPriceMatches('412', '18.5', B(762200))).toBe(true);
  });

  it('reads rates as percents without a float', () => {
    expect(ratePercent(82500)).toBe('8.25%');
    expect(ratePercent(71250)).toBe('7.125%');
    expect(ratePercent(0)).toBe('0%');
    expect(ratePercent(250000)).toBe('25%');
  });

  it('checks the 4.2 bounds', () => {
    expect(lineProblem('99999999.999', '999999.9999')).toBeNull();
    expect(lineProblem('100000000', '1')).toMatch(/quantity/);
    expect(lineProblem('-100000000.001', '1')).toMatch(/quantity/);
    expect(lineProblem('1', '1000000')).toMatch(/price/);
    expect(lineProblem('1', '-1')).toMatch(/zero or more/);
    expect(lineProblem('abc', '1')).toMatch(/not a number/);
  });
});

describe('terms and due dates (4.5.3)', () => {
  it('due on receipt is the issue date', () => {
    expect(dueDateFor({ kind: 'due_on_receipt', days: null, dayOfMonth: null }, '2026-11-27')).toBe(
      '2026-11-27',
    );
  });
  it('net 30 adds 30 days across the month end', () => {
    expect(dueDateFor({ kind: 'net_days', days: 30, dayOfMonth: null }, '2026-11-15')).toBe('2026-12-15');
    expect(dueDateFor({ kind: 'net_days', days: 30, dayOfMonth: null }, '2026-12-15')).toBe('2027-01-14');
  });
  it('day of next month clamps to February', () => {
    expect(dueDateFor({ kind: 'day_of_next_month', days: null, dayOfMonth: 31 }, '2027-01-10')).toBe(
      '2027-02-28',
    );
    expect(dueDateFor({ kind: 'day_of_next_month', days: null, dayOfMonth: 1 }, '2026-12-05')).toBe(
      '2027-01-01',
    );
  });
  it('a typed due date wins, and no terms means due on the issue date', () => {
    expect(dueDateFor({ kind: 'net_days', days: 30, dayOfMonth: null }, '2026-11-15', '2026-11-20')).toBe(
      '2026-11-20',
    );
    expect(dueDateFor(null, '2026-11-15')).toBe('2026-11-15');
  });
});

describe('dates', () => {
  it('knows real dates', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
  });
  it('adds days and months and counts days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(daysBetween('2026-10-15', '2026-11-27')).toBe(43);
    expect(formatIsoDate('2026-11-27')).toBe('Nov 27, 2026');
  });
  it('finds today in a time zone', () => {
    const late = new Date('2026-11-28T03:00:00Z');
    expect(todayInZone('America/Chicago', late)).toBe('2026-11-27');
    expect(todayInZone('UTC', late)).toBe('2026-11-28');
    expect(todayInZone('Not/AZone', late)).toBe('2026-11-28');
  });
});

describe('recurring run dates (4.5.9)', () => {
  const monthly: CadenceRule = {
    cadence: 'monthly',
    weekday: null,
    dayOfMonth: 1,
    lastDay: false,
    monthOfQuarter: null,
  };
  const lastDay: CadenceRule = {
    cadence: 'monthly',
    weekday: null,
    dayOfMonth: null,
    lastDay: true,
    monthOfQuarter: null,
  };
  const weekly: CadenceRule = {
    cadence: 'weekly',
    weekday: 1,
    dayOfMonth: null,
    lastDay: false,
    monthOfQuarter: null,
  };
  const quarterly: CadenceRule = {
    cadence: 'quarterly',
    weekday: null,
    dayOfMonth: 15,
    lastDay: false,
    monthOfQuarter: 2,
  };

  it('finds the first and next runs', () => {
    expect(firstRunOnOrAfter(monthly, '2026-11-27')).toBe('2026-12-01');
    expect(firstRunOnOrAfter(lastDay, '2027-02-01')).toBe('2027-02-28');
    expect(nextRunAfter(lastDay, '2027-02-28')).toBe('2027-03-31');
    expect(firstRunOnOrAfter(weekly, '2026-11-27')).toBe('2026-11-30');
    expect(nextRunAfter(weekly, '2026-11-30')).toBe('2026-12-07');
    expect(firstRunOnOrAfter(quarterly, '2026-11-27')).toBe('2027-02-15');
    expect(nextRunAfter(quarterly, '2027-02-15')).toBe('2027-05-15');
  });

  it('lists the due runs up to today and the end date', () => {
    expect(dueRuns(monthly, '2026-09-01', '2026-11-27', null)).toEqual({
      dates: ['2026-09-01', '2026-10-01', '2026-11-01'],
      next: '2026-12-01',
    });
    expect(dueRuns(monthly, '2026-09-01', '2026-11-27', '2026-10-15')).toEqual({
      dates: ['2026-09-01', '2026-10-01'],
      next: '2026-11-01',
    });
    expect(dueRuns(monthly, '2026-12-01', '2026-11-27', null).dates).toEqual([]);
  });

  it('says what is missing and reads the cadence in words', () => {
    expect(cadenceProblem({ ...weekly, weekday: null })).toMatch(/weekday/);
    expect(cadenceProblem({ ...monthly, dayOfMonth: 31 })).toMatch(/1 to 28/);
    expect(cadenceProblem({ ...quarterly, monthOfQuarter: null })).toMatch(/quarter/);
    expect(cadenceProblem(monthly)).toBeNull();
    expect(cadenceWords(monthly)).toBe('Every month on day 1');
    expect(cadenceWords(weekly)).toBe('Every Monday');
    expect(cadenceWords(quarterly)).toBe('Every quarter on day 15 of the second month');
  });
});

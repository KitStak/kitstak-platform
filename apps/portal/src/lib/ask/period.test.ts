import { describe, expect, test } from 'vitest';
import { DEFAULT_PERIOD_WORDS, formatPeriod, parsePeriod, type Day } from './period';

/** Wednesday 2 December 2026. */
const TODAY: Day = { year: 2026, month: 12, day: 2 };

function range(text: string): [string, string] | null {
  const found = parsePeriod(text, TODAY);
  return found ? [found.period.from, found.period.to] : null;
}

describe('parsePeriod', () => {
  test.each([
    ['today', '2026-12-02', '2026-12-02'],
    ['yesterday', '2026-12-01', '2026-12-01'],
    ['this week', '2026-11-30', '2026-12-06'],
    ['last week', '2026-11-23', '2026-11-29'],
    ['this month', '2026-12-01', '2026-12-31'],
    ['last month', '2026-11-01', '2026-11-30'],
    ['this quarter', '2026-10-01', '2026-12-31'],
    ['last quarter', '2026-07-01', '2026-09-30'],
    ['this year', '2026-01-01', '2026-12-31'],
    ['last year', '2025-01-01', '2025-12-31'],
    ['year to date', '2026-01-01', '2026-12-02'],
    ['ytd', '2026-01-01', '2026-12-02'],
    ['last 30 days', '2026-11-03', '2026-12-02'],
    ['past 7 days', '2026-11-26', '2026-12-02'],
  ])('reads "%s"', (text, from, to) => {
    expect(range(`margin on mahco ${text}`)).toEqual([from, to]);
  });

  test('reads a month name as the latest such month that has started', () => {
    expect(range('margin on mahco in september')).toEqual(['2026-09-01', '2026-09-30']);
    expect(range('margin on mahco in december')).toEqual(['2026-12-01', '2026-12-31']);
    expect(range('mahco profit sept')).toEqual(['2026-09-01', '2026-09-30']);
  });

  test('reads a month with its year', () => {
    expect(range('profit mahco september 2025')).toEqual(['2025-09-01', '2025-09-30']);
    expect(range('profit mahco feb 2024')).toEqual(['2024-02-01', '2024-02-29']);
  });

  test('reads "since" a month as from its first day to today', () => {
    expect(range('profit mahco since september')).toEqual(['2026-09-01', '2026-12-02']);
  });

  test('reads a year and a quarter', () => {
    expect(range('profit mahco 2025')).toEqual(['2025-01-01', '2025-12-31']);
    expect(range('profit mahco q3')).toEqual(['2026-07-01', '2026-09-30']);
    expect(range('profit mahco q1 2025')).toEqual(['2025-01-01', '2025-03-31']);
  });

  test('a month that has not come yet this year means last year', () => {
    const january: Day = { year: 2026, month: 1, day: 15 };
    expect(parsePeriod('profit in march', january)?.period.from).toBe('2025-03-01');
  });

  test('last quarter and last month cross the year', () => {
    const january: Day = { year: 2026, month: 1, day: 15 };
    expect(parsePeriod('last quarter', january)?.period).toMatchObject({
      from: '2025-10-01',
      to: '2025-12-31',
    });
    expect(parsePeriod('last month', january)?.period).toMatchObject({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });

  test('gives back the text without the period words', () => {
    expect(parsePeriod('what was our margin on mahco last quarter', TODAY)?.rest).toBe(
      'what was our margin on mahco',
    );
    expect(parsePeriod('profit for mahco in september 2025 please', TODAY)?.rest).toBe(
      'profit for mahco please',
    );
    expect(parsePeriod('profit mahco since september', TODAY)?.rest).toBe('profit mahco');
  });

  test('gives null when the text names no period', () => {
    expect(parsePeriod('what was our margin on mahco', TODAY)).toBeNull();
  });

  test('does not read a number inside a name as a year', () => {
    expect(parsePeriod('profit on job j-2025', TODAY)).toBeNull();
    expect(parsePeriod('profit on sku 20251', TODAY)).toBeNull();
  });

  test('does not read "may" inside another word, nor a customer called March Foods without help', () => {
    expect(parsePeriod('profit on mayfield', TODAY)).toBeNull();
  });

  test('is not thrown by capitals or extra spaces', () => {
    expect(range('Margin on Mahco   Last  Quarter')).toEqual(['2026-07-01', '2026-09-30']);
  });
});

describe('formatPeriod', () => {
  test('writes one day, a range in one year, and a range over two years', () => {
    expect(formatPeriod({ from: '2026-12-02', to: '2026-12-02' })).toBe('Dec 2, 2026');
    expect(formatPeriod({ from: '2026-07-01', to: '2026-09-30' })).toBe('Jul 1 to Sep 30, 2026');
    expect(formatPeriod({ from: '2025-12-29', to: '2026-01-04' })).toBe('Dec 29, 2025 to Jan 4, 2026');
  });
});

describe('DEFAULT_PERIOD_WORDS', () => {
  test('is itself a period the parser reads', () => {
    expect(parsePeriod(DEFAULT_PERIOD_WORDS, TODAY)).not.toBeNull();
  });
});

describe('a period word inside a name', () => {
  test.each([
    ['profit for may foods'],
    ['margin on march foods'],
    ['profit for jan smith'],
    ['profit for q3 logistics'],
    ['profit for 2025 holdings'],
    ['profit for the mar company'],
  ])('"%s" names no period', (text) => {
    expect(parsePeriod(text, TODAY)).toBeNull();
  });

  test('is still a period after "in", at the end, or at the start', () => {
    expect(range('profit for may foods in may')).toEqual(['2026-05-01', '2026-05-31']);
    expect(parsePeriod('profit for may foods in may', TODAY)?.rest).toBe('profit for may foods');
    expect(range('profit for may foods last year')).toEqual(['2025-01-01', '2025-12-31']);
    expect(range('september profit for mahco')).toEqual(['2026-09-01', '2026-09-30']);
    expect(range('profit mahco september?')).toEqual(['2026-09-01', '2026-09-30']);
  });

  test('"last 0 days" is not a period', () => {
    expect(parsePeriod('margin last 0 days', TODAY)).toBeNull();
  });
});

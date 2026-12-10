import { describe, expect, it } from 'vitest';
import {
  MAX_ANNUAL_SALARY_CENTS,
  SALARY_HOURS_PER_YEAR,
  centsToDecimal,
  formatCents,
  salaryToHourlyCents,
} from './money';

describe('salaryToHourlyCents', () => {
  it('spreads a yearly salary over 2080 hours', () => {
    expect(SALARY_HOURS_PER_YEAR).toBe(2080);
    expect(salaryToHourlyCents(5_200_000)).toBe(2500);
    expect(salaryToHourlyCents(0)).toBe(0);
  });

  it('rounds half away from zero once', () => {
    // $50,000 / 2080 = $24.038461...
    expect(salaryToHourlyCents(5_000_000)).toBe(2404);
    // 1040 cents / 2080 = 0.5 cent rounds up to 1.
    expect(salaryToHourlyCents(1040)).toBe(1);
    expect(salaryToHourlyCents(1039)).toBe(0);
  });

  it('keeps the largest salary within the wage Crew can store', () => {
    expect(salaryToHourlyCents(MAX_ANNUAL_SALARY_CENTS)).toBeLessThanOrEqual(1_000_000);
  });

  it('refuses a salary that is not whole cents, 0 or more', () => {
    expect(() => salaryToHourlyCents(-1)).toThrow(RangeError);
    expect(() => salaryToHourlyCents(10.5)).toThrow(RangeError);
  });
});

describe('cents text', () => {
  it('formats a salary with thousands separators', () => {
    expect(formatCents(5_200_000)).toBe('$52,000.00');
    expect(centsToDecimal(2404)).toBe('24.04');
  });
});

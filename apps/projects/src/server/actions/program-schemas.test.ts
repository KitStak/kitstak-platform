import { describe, expect, it } from 'vitest';
import { createManySchema } from '@/server/operations/builds';

describe('plan qty', () => {
  const row = { variantId: null, buildDate: '2026-12-03' };

  it('accepts a number or a numeric string', () => {
    expect(
      createManySchema.parse({ key: 'DUDE', rows: [{ ...row, plannedQty: 216 }] }).rows[0]?.plannedQty,
    ).toBe('216');
    expect(
      createManySchema.parse({ key: 'DUDE', rows: [{ ...row, plannedQty: '400' }] }).rows[0]?.plannedQty,
    ).toBe('400');
    expect(
      createManySchema.parse({ key: 'DUDE', rows: [{ ...row, plannedQty: '1' }] }).rows[0]?.plannedQty,
    ).toBe('1');
  });

  it('refuses a quantity that is not a plain number', () => {
    expect(
      createManySchema.safeParse({ key: 'DUDE', rows: [{ ...row, plannedQty: '400 kits' }] }).success,
    ).toBe(false);
    expect(createManySchema.safeParse({ key: 'DUDE', rows: [{ ...row, plannedQty: '' }] }).success).toBe(
      false,
    );
  });
});

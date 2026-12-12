import { describe, expect, it } from 'vitest';
import { customerCodeFromName, firstFreeCode } from './customer-codes';

describe('customerCodeFromName', () => {
  it('takes the first word, upper case, at most 6 characters (the WMS rule)', () => {
    expect(customerCodeFromName('Harbor Roast Collective')).toBe('HARBOR');
    expect(customerCodeFromName('Bright Glow Skincare')).toBe('BRIGHT');
    expect(customerCodeFromName('acme')).toBe('ACME');
    expect(customerCodeFromName('Northpeak Outfitters')).toBe('NORTHP');
  });

  it('keeps letters and numbers only, and drops accents', () => {
    expect(customerCodeFromName('3M Co.')).toBe('3M');
    expect(customerCodeFromName('Résumé Labs')).toBe('RESUME');
    expect(customerCodeFromName("O'Brien & Sons")).toBe('OBRIEN');
  });

  it('joins the next words when the first is a single character', () => {
    expect(customerCodeFromName('A Plus Labs')).toBe('APLUS');
    expect(customerCodeFromName('X')).toBe('CUST');
  });

  it('falls back to CUST for a name with no letters or numbers', () => {
    expect(customerCodeFromName('')).toBe('CUST');
    expect(customerCodeFromName('  &&  ')).toBe('CUST');
  });
});

describe('firstFreeCode', () => {
  it('returns the base when it is free', () => {
    expect(firstFreeCode('HARBOR', new Set())).toBe('HARBOR');
  });

  it('adds the first free number', () => {
    expect(firstFreeCode('HARBOR', new Set(['HARBOR']))).toBe('HARBOR2');
    expect(firstFreeCode('HARBOR', new Set(['HARBOR', 'HARBOR2', 'HARBOR3']))).toBe('HARBOR4');
  });

  it('never goes past 20 characters', () => {
    const base = 'ABCDEFGHIJKLMNOPQRST';
    const code = firstFreeCode(base, new Set([base]));
    expect(code).toBe('ABCDEFGHIJKLMNOPQRS2');
    expect(code!.length).toBe(20);
  });

  it('puts the separator before the number', () => {
    expect(firstFreeCode('HARBOR-ROAST', new Set(['HARBOR-ROAST']), '-')).toBe('HARBOR-ROAST-2');
  });

  it('gives up after 999', () => {
    const taken = new Set(['AB', ...Array.from({ length: 998 }, (_, i) => `AB${i + 2}`)]);
    expect(firstFreeCode('AB', taken)).toBeNull();
  });
});

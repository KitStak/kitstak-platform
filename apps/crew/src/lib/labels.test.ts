import { describe, expect, it } from 'vitest';
import { linkLabel, withoutDashes } from './labels';

describe('withoutDashes', () => {
  it('turns a spaced hyphen, a double hyphen, an en dash and an em dash into a space', () => {
    expect(withoutDashes('KS2 - Overflow')).toBe('KS2 Overflow');
    expect(withoutDashes('KS2--Overflow')).toBe('KS2 Overflow');
    expect(withoutDashes('KS2 – Overflow')).toBe('KS2 Overflow');
    expect(withoutDashes('KS2—Overflow')).toBe('KS2 Overflow');
  });

  it('keeps a hyphen inside a word', () => {
    expect(withoutDashes('Co-Packing  Line')).toBe('Co-Packing Line');
  });
});

describe('linkLabel', () => {
  it('drops the code when the name already starts with it', () => {
    expect(linkLabel('KS2 - Overflow', 'KS2')).toBe('KS2 Overflow');
    expect(linkLabel('MLT1 Main Fulfillment', 'MLT1')).toBe('MLT1 Main Fulfillment');
  });

  it('adds the code after a name that does not show it', () => {
    expect(linkLabel('Main site', 'MAIN')).toBe('Main site (MAIN)');
  });

  it('falls back to the code for an empty name', () => {
    expect(linkLabel(' - ', 'KS2')).toBe('KS2');
  });
});

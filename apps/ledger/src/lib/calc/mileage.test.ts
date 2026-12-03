import { describe, expect, it } from 'vitest';
import { mileageCents, mileageWords, parseMileRate, parseMiles } from './mileage';

describe('mileage', () => {
  it('reads a distance with one decimal at most', () => {
    expect(parseMiles('42')).toBe('42');
    expect(parseMiles(' 1,204.5 ')).toBe('1204.5');
    expect(parseMiles('12.0')).toBe('12');
    expect(parseMiles('0')).toBeNull();
    expect(parseMiles('12.55')).toBeNull();
    expect(parseMiles('10000.1')).toBeNull();
    expect(parseMiles('-3')).toBeNull();
    expect(parseMiles('far')).toBeNull();
  });

  it('reads a rate per mile up to $10', () => {
    expect(parseMileRate('0.7')).toBe('0.7000');
    expect(parseMileRate('$0.655')).toBe('0.6550');
    expect(parseMileRate('0')).toBe('0.0000');
    expect(parseMileRate('10.5')).toBeNull();
    expect(parseMileRate('0.12345')).toBeNull();
  });

  it('pays miles times the rate, to the cent, half a cent up', () => {
    expect(mileageCents('42.5', '0.7000')).toBe(BigInt(2975));
    expect(mileageCents('1', '0.6550')).toBe(BigInt(66));
    expect(mileageCents('0.1', '0.0050')).toBe(BigInt(0));
    expect(mileageCents('10000', '10.0000')).toBe(BigInt(10_000_000));
  });

  it('says what was paid in plain words', () => {
    expect(mileageWords('42.5', '0.7000')).toBe('42.5 miles at $0.70 a mile');
    expect(mileageWords('1', '0.6550')).toBe('1 mile at $0.655 a mile');
  });
});

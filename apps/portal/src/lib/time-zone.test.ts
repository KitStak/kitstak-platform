import { describe, expect, it } from 'vitest';
import { validTimeZone } from './time-zone';

describe('validTimeZone', () => {
  it('keeps a known IANA zone', () => {
    expect(validTimeZone('America/New_York')).toBe('America/New_York');
    expect(validTimeZone('UTC')).toBe('UTC');
  });

  it('refuses empty, unknown and non string values', () => {
    expect(validTimeZone('')).toBeNull();
    expect(validTimeZone('   ')).toBeNull();
    expect(validTimeZone('Mars/Olympus')).toBeNull();
    expect(validTimeZone(null)).toBeNull();
    expect(validTimeZone(42)).toBeNull();
  });
});

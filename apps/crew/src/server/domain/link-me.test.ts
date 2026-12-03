import { describe, expect, it } from 'vitest';
import { splitName } from './link-me';

describe('splitName', () => {
  it('puts the last word in the last name', () => {
    expect(splitName('Maria del Carmen Lopez')).toEqual({ firstName: 'Maria del Carmen', lastName: 'Lopez' });
  });
  it('keeps one word as the first name', () => {
    expect(splitName('  Admin ')).toEqual({ firstName: 'Admin', lastName: '' });
    expect(splitName(null)).toEqual({ firstName: '', lastName: '' });
  });
});

import { describe, expect, test } from 'vitest';
import { siblingLevel, siblingShows, siblingsLevel } from './sibling';

describe('siblingLevel (CR-4)', () => {
  test('a full sibling powers every use', () => {
    expect(siblingLevel('full', 'read')).toBe('full');
    expect(siblingLevel('full', 'write')).toBe('full');
    expect(siblingLevel('full', 'closes_fallback')).toBe('full');
  });

  test('a view only sibling shows read only and allows no write (AF-18)', () => {
    expect(siblingLevel('read_only', 'read')).toBe('read_only');
    expect(siblingLevel('read_only', 'write')).toBe('off');
  });

  test('a view only sibling does not close the host fallback', () => {
    expect(siblingLevel('read_only', 'closes_fallback')).toBe('off');
  });

  test('a locked sibling turns every use off', () => {
    expect(siblingLevel('locked', 'read')).toBe('off');
    expect(siblingLevel('locked', 'write')).toBe('off');
    expect(siblingLevel('locked', 'closes_fallback')).toBe('off');
  });

  test('siblingShows is true unless locked', () => {
    expect(siblingShows('full')).toBe(true);
    expect(siblingShows('read_only')).toBe(true);
    expect(siblingShows('locked')).toBe(false);
  });
});

describe('siblingsLevel', () => {
  test('the lowest level over every sibling wins', () => {
    expect(siblingsLevel(['full', 'full'], 'read')).toBe('full');
    expect(siblingsLevel(['full', 'read_only'], 'read')).toBe('read_only');
    expect(siblingsLevel(['read_only', 'locked'], 'read')).toBe('off');
    expect(siblingsLevel(['full', 'read_only'], 'write')).toBe('off');
  });

  test('no siblings needed reads as full', () => {
    expect(siblingsLevel([], 'read')).toBe('full');
  });
});

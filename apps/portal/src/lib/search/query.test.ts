import { describe, expect, test } from 'vitest';
import {
  MAX_QUERY_LENGTH,
  likePattern,
  normalizeQuery,
  queryWords,
  MIN_RECORD_QUERY_LENGTH,
  recordQuery,
} from './query';

describe('normalizeQuery', () => {
  test('trims the ends and joins runs of spaces', () => {
    expect(normalizeQuery('  Mahco   Inc ')).toBe('Mahco Inc');
  });

  test('gives null for text too short to search', () => {
    expect(normalizeQuery('')).toBeNull();
    expect(normalizeQuery(' a ')).toBeNull();
  });

  test('keeps a two character query, such as a short SKU prefix', () => {
    expect(normalizeQuery('ab')).toBe('ab');
  });

  test('cuts a very long query to the limit', () => {
    const long = 'x'.repeat(MAX_QUERY_LENGTH + 40);
    expect(normalizeQuery(long)).toHaveLength(MAX_QUERY_LENGTH);
  });

  test('gives null for anything that is not text', () => {
    expect(normalizeQuery(undefined)).toBeNull();
    expect(normalizeQuery(42)).toBeNull();
    expect(normalizeQuery({ q: 'mahco' })).toBeNull();
  });

  test('drops control characters', () => {
    expect(normalizeQuery('ma\u0000hco\n')).toBe('mahco');
  });
});

describe('likePattern', () => {
  test('wraps the text so it matches anywhere', () => {
    expect(likePattern('mahco')).toBe('%mahco%');
  });

  test('escapes the characters LIKE treats as wildcards', () => {
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });
});

describe('queryWords', () => {
  test('splits into lower case words', () => {
    expect(queryWords('Mahco  FALL kit')).toEqual(['mahco', 'fall', 'kit']);
  });
});
describe('pasted text', () => {
  test('keeps two lines as two words', () => {
    expect(normalizeQuery('john\nsmith')).toBe('john smith');
  });

  test('reads at most six words', () => {
    expect(queryWords('a b c d e f g h')).toHaveLength(6);
  });
});

describe('recordQuery', () => {
  test('gives null until there are three characters', () => {
    expect(recordQuery('ma')).toBeNull();
    expect(recordQuery(' ma ')).toBeNull();
    expect(recordQuery('m'.repeat(MIN_RECORD_QUERY_LENGTH - 1))).toBeNull();
  });

  test('gives the cleaned text from three characters on', () => {
    expect(recordQuery('  Mah ')).toBe(normalizeQuery('  Mah '));
    expect(recordQuery('mahco fall')).toBe('mahco fall');
  });

  test('gives null for anything that is not text', () => {
    expect(recordQuery(undefined)).toBeNull();
    expect(recordQuery(123)).toBeNull();
  });
});

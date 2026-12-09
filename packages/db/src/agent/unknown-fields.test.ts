import { describe, expect, it } from 'vitest';
import { unknownFields } from './unknown-fields';

describe('unknownFields', () => {
  it('names every field a schema dropped, and nothing else', () => {
    expect(
      unknownFields({ a: 1, b: { c: 1, d: 2 }, e: [{ f: 1, g: 2 }] }, { a: 1, b: { c: 1 }, e: [{ f: 1 }] }),
    ).toEqual(['b.d', 'e.0.g']);
    expect(unknownFields({ a: undefined, n: null }, { n: null })).toEqual([]);
    expect(unknownFields({ map: { x: 1 } }, { map: { x: 1 }, filled: true })).toEqual([]);
    expect(unknownFields([], {})).toEqual([]);
    const deep = JSON.parse(`${'{"a":'.repeat(5_000)}1${'}'.repeat(5_000)}`) as unknown;
    expect(unknownFields(deep, deep)).toHaveLength(1);
  });
});

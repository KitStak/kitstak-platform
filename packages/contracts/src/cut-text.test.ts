import { describe, expect, it } from 'vitest';
import { cutText } from './cut-text';

const SMILE = '\u{1F600}';

describe('cutText', () => {
  it('keeps a text that fits as it is', () => {
    expect(cutText('', 5)).toBe('');
    expect(cutText('Hello', 5)).toBe('Hello');
    expect(cutText(`abc${SMILE}`, 5)).toBe(`abc${SMILE}`);
  });

  it('keeps no text as null', () => {
    expect(cutText(null, 5)).toBeNull();
    expect(cutText(undefined, 5)).toBeNull();
  });

  it('cuts like slice when no emoji is on the boundary', () => {
    expect(cutText('Hello there', 5)).toBe('Hello');
    expect(cutText(`${SMILE}abcdef`, 4)).toBe(`${SMILE}ab`);
    expect(cutText('Hello', 0)).toBe('');
  });

  it('leaves out an emoji that does not fit whole', () => {
    expect(cutText(`abcd${SMILE}`, 5)).toBe('abcd');
    expect(cutText(SMILE, 1)).toBe('');
    for (let max = 0; max <= 12; max += 1) {
      const cut = cutText(`a${SMILE}b${SMILE}${SMILE}c`, max);
      expect(cut.length).toBeLessThanOrEqual(max);
      expect(cut.isWellFormed()).toBe(true);
    }
  });
});

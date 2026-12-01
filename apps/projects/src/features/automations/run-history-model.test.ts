import { describe, expect, it } from 'vitest';
import { hasRunHistory } from './run-history-model';

describe('hasRunHistory', () => {
  it('is false before anything has run', () => {
    expect(hasRunHistory([{ runCount: 0 }], 0)).toBe(false);
  });

  it('is true from a fresh run or from a rule that ran before', () => {
    expect(hasRunHistory([], 1)).toBe(true);
    expect(hasRunHistory([{ runCount: 0 }, { runCount: 4 }], 0)).toBe(true);
  });
});

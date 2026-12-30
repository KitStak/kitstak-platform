import { describe, expect, it } from 'vitest';
import { exportEnding } from './readme';

describe('exportEnding', () => {
  it('is complete only when every file is', () => {
    expect(exportEnding([])).toBe('complete');
    expect(exportEnding([{}, { state: 'complete' }])).toBe('complete');
    expect(exportEnding([{ state: 'complete' }, { state: 'failed' }])).toBe('incomplete');
  });

  it('is too large when a file was cut short or left out, also next to an error', () => {
    expect(exportEnding([{ state: 'complete' }, { state: 'cut' }])).toBe('too_large');
    expect(exportEnding([{ state: 'failed' }, { state: 'skipped' }])).toBe('too_large');
  });
});

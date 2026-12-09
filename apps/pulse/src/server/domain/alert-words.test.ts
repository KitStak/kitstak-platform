import { describe, expect, it } from 'vitest';
import { renderAlertWords } from './alert-words';

const params = { jobNumber: 'J-1001', jobName: 'Gift kits', marginBp: 3700, thresholdBp: 4000 };

describe('a margin alert says which number is which', () => {
  it('names the alert line and the target, so a job over its target is not read as under it', () => {
    expect(renderAlertWords('margin_below', { ...params, targetBp: 3000 }, true).body).toBe(
      'Margin is heading for 37%. Alert below 40%, target 30%.',
    );
  });

  it('works for alerts stored before the target was kept, and for a job with none', () => {
    expect(renderAlertWords('margin_below', params, true).body).toBe(
      'Margin is heading for 37%. Alert below 40%.',
    );
    expect(renderAlertWords('margin_below', { ...params, targetBp: null }, true).body).toBe(
      'Margin is heading for 37%. Alert below 40%.',
    );
  });

  it('tells a reader without money no number at all', () => {
    expect(renderAlertWords('margin_below', { ...params, targetBp: 3000 }, false).body).not.toMatch(/\d/);
  });
});

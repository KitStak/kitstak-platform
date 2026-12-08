import { describe, expect, it } from 'vitest';
import { funnelStageNow, isNothingYet, numbersCaption, rankedRows, visiblePoints } from './quiet';

const VALUE = { key: 'value', title: 'Deal value', type: 'currency' as const };

describe('quiet widgets', () => {
  it('treats a bare 0 as nothing yet, but not a missed goal or a drop to 0', () => {
    expect(isNothingYet({ total: 0, hasGoal: false, hasComparison: false })).toBe(true);
    expect(isNothingYet({ total: 0, hasGoal: true, hasComparison: false })).toBe(false);
    expect(isNothingYet({ total: 0, hasGoal: false, hasComparison: true })).toBe(false);
    expect(isNothingYet({ total: 5, hasGoal: false, hasComparison: false })).toBe(false);
  });

  it('captions only the values that are not plain totals', () => {
    expect(numbersCaption('sum', VALUE)).toBeNull();
    expect(numbersCaption('count', null)).toBeNull();
    expect(numbersCaption('average', VALUE)).toBe('Average of Deal value');
  });

  it('ranks only people with a result', () => {
    expect(rankedRows([{ value: 0 }, { value: 3 }])).toEqual([{ value: 3 }]);
  });

  it('counts the points a chart would show', () => {
    const points = [{ value: 4 }, { value: 0 }];
    expect(visiblePoints('bar', points)).toHaveLength(1);
    expect(visiblePoints('line', points)).toHaveLength(2);
    expect(visiblePoints('line', [{ value: 0 }, { value: 0 }])).toHaveLength(0);
  });

  it('says how many deals sit in a funnel stage now, and their value only when there is one (KS-07)', () => {
    expect(funnelStageNow({ current: 3, value: 1200, hasValueColumn: true })).toEqual({
      count: 3,
      value: 1200,
    });
    expect(funnelStageNow({ current: 3, value: 0, hasValueColumn: true })).toEqual({ count: 3, value: null });
    expect(funnelStageNow({ current: 3, value: 3, hasValueColumn: false })).toEqual({
      count: 3,
      value: null,
    });
  });
});

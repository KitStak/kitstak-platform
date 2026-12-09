import { describe, expect, it } from 'vitest';
import { fillLabel, summarizeWeekPlan, type PlanDayInput } from './schedule-plan';

const day = (date: string, patch: Partial<PlanDayInput> = {}): PlanDayInput => ({
  date,
  hasWork: true,
  peopleNeeded: 24,
  scheduled: 24,
  gap: 0,
  hoursNeeded100: 19200,
  tempCostCents: null,
  ...patch,
});

describe('summarizeWeekPlan', () => {
  it('lists the short days from today on and adds the plan hours', () => {
    const days = [
      day('2026-12-01', { gap: 5, scheduled: 19, peopleNeeded: 24 }),
      day('2026-12-03', { gap: 18, scheduled: 24, peopleNeeded: 42, hoursNeeded100: 33600 }),
      day('2026-12-04'),
      day('2026-12-05', { hasWork: false, peopleNeeded: null, gap: null, hoursNeeded100: 0 }),
    ];
    const out = summarizeWeekPlan(
      days,
      { '2026-12-01': 9120, '2026-12-03': 11520, '2026-12-04': 11520, '2026-12-05': 600 },
      '2026-12-03',
    );
    expect(out.shortDays).toEqual([{ date: '2026-12-03', short: 18, needed: 42, scheduled: 24 }]);
    expect(out.peopleShort).toBe(18);
    expect(out.planHours100).toBe(19200 + 33600 + 19200);
    expect(out.scheduledMinutes).toBe(9120 + 11520 + 11520);
    expect(out.tempCostCents).toBeNull();
  });

  it('adds the temp cost only when every short day has one', () => {
    const days = [
      day('2026-12-03', { gap: 2, tempCostCents: 50000 }),
      day('2026-12-04', { gap: 1, tempCostCents: 25000 }),
    ];
    expect(summarizeWeekPlan(days, {}, '2026-12-03').tempCostCents).toBe(75000);
    expect(
      summarizeWeekPlan([...days, day('2026-12-05', { gap: 1 })], {}, '2026-12-03').tempCostCents,
    ).toBeNull();
  });
});

describe('fillLabel', () => {
  it('says filled and open in words', () => {
    expect(fillLabel(24, 24)).toBe('24 of 24 filled');
    expect(fillLabel(20, 24)).toBe('20 of 24 filled, 4 open');
  });
});

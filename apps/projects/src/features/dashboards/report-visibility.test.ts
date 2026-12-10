import { describe, expect, it } from 'vitest';
import type { ReportDTO } from '@/lib/types';
import {
  showsBurn,
  showsCycleTime,
  showsOverdueByPerson,
  showsVelocity,
  showsWorkload,
} from './report-visibility';

const people = (...rows: { open: number; overdue: number }[]) => ({
  people: rows as unknown as ReportDTO['people'],
});
const weeks = (...rows: { completed: number; medianCycleDays: number | null }[]) => ({
  weeks: rows as unknown as ReportDTO['weeks'],
});

describe('report panels', () => {
  it('draws the per person panels from two people up', () => {
    expect(showsWorkload(people({ open: 11, overdue: 0 }))).toBe(false);
    expect(showsWorkload(people({ open: 8, overdue: 0 }, { open: 3, overdue: 1 }))).toBe(true);
    expect(showsOverdueByPerson(people({ open: 8, overdue: 0 }, { open: 3, overdue: 1 }))).toBe(false);
  });

  it('draws weekly charts only when two weeks have a value', () => {
    const one = weeks({ completed: 0, medianCycleDays: null }, { completed: 1, medianCycleDays: 0 });
    expect(showsVelocity(one)).toBe(false);
    expect(showsCycleTime(one)).toBe(false);
    const two = weeks({ completed: 2, medianCycleDays: 3 }, { completed: 1, medianCycleDays: 0 });
    expect(showsVelocity(two)).toBe(true);
    expect(showsCycleTime(two)).toBe(true);
  });

  it('draws the burn chart once there are two days of work', () => {
    const burn = (...scopes: (number | null)[]) => ({
      burn: scopes.map((scope) => ({ scope })) as unknown as ReportDTO['burn'],
    });
    expect(showsBurn(burn(0, 4))).toBe(false);
    expect(showsBurn(burn(3, 4, null))).toBe(true);
  });
});

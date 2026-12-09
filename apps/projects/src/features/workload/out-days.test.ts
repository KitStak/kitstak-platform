import { describe, expect, it } from 'vitest';
import { outDaysByWeek, type OutDay } from './out-days';

const WEEK = '2026-12-07'; // a Monday
const NEXT = '2026-12-14';

describe('outDaysByWeek (Crew time off on the workload)', () => {
  it('marks each person only in the week the days fall in', () => {
    const days: OutDay[] = [
      { userId: 'u1', date: '2026-12-08', fullDay: true },
      { userId: 'u1', date: '2026-12-07', fullDay: true },
      { userId: 'u2', date: '2026-12-16', fullDay: false },
      { userId: 'u3', date: '2026-12-21', fullDay: true },
    ];
    const marks = outDaysByWeek(days, [WEEK, NEXT]);
    expect(marks.get('u1')?.get(WEEK)).toEqual({
      days: [
        { date: '2026-12-07', fullDay: true },
        { date: '2026-12-08', fullDay: true },
      ],
      label: 'Out Mon, Tue',
      detail: 'Out Monday, Dec 7 and Tuesday, Dec 8',
    });
    expect(marks.get('u1')?.has(NEXT)).toBe(false);
    expect(marks.get('u2')?.get(NEXT)?.label).toBe('Out part of Wed');
    expect(marks.has('u3')).toBe(false);
  });

  it('says all week when every work day is a full day out', () => {
    const days = ['07', '08', '09', '10', '11'].map((d) => ({
      userId: 'u1',
      date: `2026-12-${d}`,
      fullDay: true,
    }));
    expect(outDaysByWeek(days, [WEEK]).get('u1')?.get(WEEK)?.label).toBe('Out all week');
  });

  it('lists a part day among full days and ignores a repeated day', () => {
    const days: OutDay[] = [
      { userId: 'u1', date: '2026-12-09', fullDay: true },
      { userId: 'u1', date: '2026-12-10', fullDay: false },
      { userId: 'u1', date: '2026-12-09', fullDay: true },
    ];
    expect(outDaysByWeek(days, [WEEK]).get('u1')?.get(WEEK)?.label).toBe('Out Wed, Thu (part)');
  });

  it('marks nothing when Crew sent no days (not connected)', () => {
    expect(outDaysByWeek([], [WEEK, NEXT]).size).toBe(0);
  });
});

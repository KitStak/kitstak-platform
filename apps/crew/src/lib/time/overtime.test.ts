import { describe, expect, it } from 'vitest';
import { splitWeek } from './overtime';
import { CALIFORNIA, FEDERAL } from './presets';
import { hoursText } from './round';
import { weekDates } from './zone';

const WEEK = weekDates('2026-11-29'); // Sunday to Saturday
const week = (hours: readonly number[]) =>
  WEEK.map((date, index) => ({ date, workedMinutes: Math.round((hours[index] ?? 0) * 60) }));
const hrs = (split: ReturnType<typeof splitWeek>) => ({
  regular: hoursText(split.regularMinutes),
  ot: hoursText(split.otMinutes),
  dt: hoursText(split.dtMinutes),
});

describe('time/overtime (SPEC 4.4)', () => {
  it('Federal: Monday to Friday 8.5 hours each is 40.00 regular and 2.50 overtime', () => {
    const split = splitWeek(week([0, 8.5, 8.5, 8.5, 8.5, 8.5, 0]), FEDERAL);
    expect(split.days.slice(1, 5).map((day) => hoursText(day.regularMinutes))).toEqual([
      '8.50',
      '8.50',
      '8.50',
      '8.50',
    ]);
    expect(hoursText(split.days[5]!.regularMinutes)).toBe('6.00');
    expect(hoursText(split.days[5]!.otMinutes)).toBe('2.50');
    expect(hrs(split)).toEqual({ regular: '40.00', ot: '2.50', dt: '0.00' });
  });

  it('California: Monday 10, Tuesday 13, Wednesday to Friday 8, Saturday 6 is 40.00, 12.00 and 1.00', () => {
    const split = splitWeek(week([0, 10, 13, 8, 8, 8, 6]), CALIFORNIA);
    const day = (index: number) => [
      hoursText(split.days[index]!.regularMinutes),
      hoursText(split.days[index]!.otMinutes),
      hoursText(split.days[index]!.dtMinutes),
    ];
    expect(day(1)).toEqual(['8.00', '2.00', '0.00']);
    expect(day(2)).toEqual(['8.00', '4.00', '1.00']);
    expect(day(3)).toEqual(['8.00', '0.00', '0.00']);
    expect(day(5)).toEqual(['8.00', '0.00', '0.00']);
    expect(day(6)).toEqual(['0.00', '6.00', '0.00']);
    expect(hrs(split)).toEqual({ regular: '40.00', ot: '12.00', dt: '1.00' });
  });

  it('California seventh day: the first 8 hours are overtime and the rest double time', () => {
    const split = splitWeek(week([4, 4, 4, 4, 4, 4, 10]), CALIFORNIA);
    const last = split.days[6]!;
    expect([last.regularMinutes, last.otMinutes, last.dtMinutes]).toEqual([0, 480, 120]);
    expect(split.regularMinutes).toBe(24 * 60);
  });

  it('no seventh day rule when a day in the week was off', () => {
    const split = splitWeek(week([0, 4, 4, 4, 4, 4, 10]), CALIFORNIA);
    expect(split.days[6]!.dtMinutes).toBe(0);
    expect(split.days[6]!.otMinutes).toBe(120);
  });

  it('exempt people get every minute regular', () => {
    const split = splitWeek(week([0, 12, 12, 12, 12, 12, 0]), CALIFORNIA, { exempt: true });
    expect(split.otMinutes + split.dtMinutes).toBe(0);
    expect(split.regularMinutes).toBe(3600);
  });

  it('two sites in one week are one overtime week (the caller sums every site per day)', () => {
    const split = splitWeek(week([0, 9, 9, 9, 9, 9, 0]), FEDERAL);
    expect(hrs(split)).toEqual({ regular: '40.00', ot: '5.00', dt: '0.00' });
  });

  it('property: buckets always sum to worked, for random weeks and both presets', () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let run = 0; run < 300; run += 1) {
      const minutes = WEEK.map((date) => ({
        date,
        workedMinutes: next() < 0.2 ? 0 : Math.floor(next() * 900),
      }));
      for (const rules of [FEDERAL, CALIFORNIA]) {
        const split = splitWeek(minutes, rules);
        for (const day of split.days) {
          expect(day.regularMinutes + day.otMinutes + day.dtMinutes).toBe(day.workedMinutes);
          expect(Math.min(day.regularMinutes, day.otMinutes, day.dtMinutes)).toBeGreaterThanOrEqual(0);
        }
        expect(split.regularMinutes).toBeLessThanOrEqual(2400);
      }
    }
  });
});

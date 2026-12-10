import { describe, expect, it } from 'vitest';
import {
  balanceOf,
  balanceText,
  datesBetween,
  hoursToMinutes,
  planTimeOffDays,
  rangesOverlap,
  setDelta,
  totalMinutes,
  usedRows,
} from './time-off';

// Week starts Sunday (0). 2026-12-07 is a Monday.
describe('time off: which days a request uses', () => {
  it('a week not scheduled yet uses Monday to Friday at 8 hours', () => {
    const days = planTimeOffDays({
      startDate: '2026-12-06',
      endDate: '2026-12-12',
      minutesPerDay: null,
      shifts: [],
      siteWeekStart: 0,
    });
    expect(days.map((day) => day.date)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
    ]);
    expect(totalMinutes(days)).toBe(2400);
    expect(days.every((day) => !day.fromShift)).toBe(true);
  });
  it('a scheduled week uses the shift paid minutes and skips days off', () => {
    const shifts = [
      { date: '2026-12-07', paidMinutes: 480 },
      { date: '2026-12-08', paidMinutes: 600 },
      { date: '2026-12-12', paidMinutes: 480 },
    ];
    const days = planTimeOffDays({
      startDate: '2026-12-07',
      endDate: '2026-12-12',
      minutesPerDay: null,
      shifts,
      siteWeekStart: 0,
    });
    expect(days).toEqual([
      { date: '2026-12-07', minutes: 480, fromShift: true },
      { date: '2026-12-08', minutes: 600, fromShift: true },
      { date: '2026-12-12', minutes: 480, fromShift: true },
    ]);
  });
  it('hours per day use that many minutes on each work day', () => {
    const days = planTimeOffDays({
      startDate: '2026-12-07',
      endDate: '2026-12-08',
      minutesPerDay: 240,
      shifts: [{ date: '2026-12-07', paidMinutes: 480 }],
      siteWeekStart: 0,
    });
    expect(days).toEqual([{ date: '2026-12-07', minutes: 240, fromShift: true }]);
  });
  it('one sick day on a weekend with no shift uses nothing', () => {
    expect(
      planTimeOffDays({
        startDate: '2026-12-12',
        endDate: '2026-12-12',
        minutesPerDay: null,
        shifts: [],
        siteWeekStart: 0,
      }),
    ).toEqual([]);
  });
  it('a request across two weeks mixes scheduled and not scheduled weeks', () => {
    const days = planTimeOffDays({
      startDate: '2026-12-11',
      endDate: '2026-12-15',
      minutesPerDay: null,
      shifts: [{ date: '2026-12-11', paidMinutes: 510 }],
      siteWeekStart: 0,
    });
    expect(days.map((day) => `${day.date}:${day.minutes}`)).toEqual([
      '2026-12-11:510',
      '2026-12-14:480',
      '2026-12-15:480',
    ]);
  });
  it('a week that starts on Monday is read per site', () => {
    // Sunday 2026-12-13 belongs to the Monday 2026-12-07 week, which is scheduled, so it is a day off.
    const days = planTimeOffDays({
      startDate: '2026-12-13',
      endDate: '2026-12-14',
      minutesPerDay: null,
      shifts: [{ date: '2026-12-07', paidMinutes: 480 }],
      siteWeekStart: 1,
    });
    expect(days.map((day) => day.date)).toEqual(['2026-12-14']);
  });
});

describe('time off: the balance ledger', () => {
  it('a balance import and a used request add up', () => {
    // Imported 40 hours, then a 2 day request of 8 hours each is approved.
    const ledger = [
      { minutes: 2400 },
      ...usedRows([
        { date: '2026-12-07', minutes: 480, fromShift: true },
        { date: '2026-12-08', minutes: 480, fromShift: true },
      ]),
    ];
    expect(balanceOf(ledger)).toBe(1440);
    expect(balanceText(balanceOf(ledger))).toBe('24.00 h');
  });
  it('setting a balance writes the difference', () => {
    expect(setDelta(1440, 2400)).toBe(960);
    expect(setDelta(2400, 600)).toBe(-1800);
    expect(balanceOf([{ minutes: 1440 }, { minutes: setDelta(1440, 600) }])).toBe(600);
  });
  it('used rows are minus minutes and skip empty days', () => {
    expect(
      usedRows([
        { date: '2026-12-07', minutes: 0, fromShift: false },
        { date: '2026-12-08', minutes: 450, fromShift: true },
      ]),
    ).toEqual([{ date: '2026-12-08', minutes: -450 }]);
  });
  it('a balance below zero reads with a minus sign', () => {
    expect(balanceText(-90)).toBe('-1.50 h');
  });
  it('hours typed by people become minutes', () => {
    expect(hoursToMinutes('8')).toBe(480);
    expect(hoursToMinutes('7.5')).toBe(450);
    expect(hoursToMinutes('7,25')).toBe(435);
    expect(hoursToMinutes('-4')).toBe(-240);
    expect(hoursToMinutes('eight')).toBeNull();
  });
});

describe('time off: dates', () => {
  it('lists every date in a range', () => {
    expect(datesBetween('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });
  it('ranges that share a day overlap', () => {
    expect(
      rangesOverlap(
        { startDate: '2026-12-07', endDate: '2026-12-09' },
        { startDate: '2026-12-09', endDate: '2026-12-10' },
      ),
    ).toBe(true);
    expect(
      rangesOverlap(
        { startDate: '2026-12-07', endDate: '2026-12-08' },
        { startDate: '2026-12-09', endDate: '2026-12-10' },
      ),
    ).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  formatTimeOfDay,
  parseClock,
  wallClock,
  weekDates,
  weekStartOf,
  zonedToUtc,
  zoneOffsetMinutes,
} from './zone';

const NY = 'America/New_York';

describe('site zone math (SPEC 4.1)', () => {
  it('turns a wall clock time into the right instant in winter and summer', () => {
    expect(zonedToUtc('2026-12-01', '06:00', NY).toISOString()).toBe('2026-12-01T11:00:00.000Z');
    expect(zonedToUtc('2026-07-01', '06:00', NY).toISOString()).toBe('2026-07-01T10:00:00.000Z');
    expect(zonedToUtc('2026-12-01', '23:30', 'America/Los_Angeles').toISOString()).toBe(
      '2026-12-02T07:30:00.000Z',
    );
  });

  it('handles both DST changes: a 7 hour and a 9 hour night shift', () => {
    const springStart = zonedToUtc('2026-03-07', '22:00', NY);
    const springEnd = zonedToUtc('2026-03-08', '06:00', NY);
    expect((springEnd.getTime() - springStart.getTime()) / 3_600_000).toBe(7);
    const fallStart = zonedToUtc('2026-10-31', '22:00', NY);
    const fallEnd = zonedToUtc('2026-11-01', '06:00', NY);
    expect((fallEnd.getTime() - fallStart.getTime()) / 3_600_000).toBe(9);
  });

  it('puts a skipped time after the gap and a repeated time on the first pass', () => {
    expect(wallClock(zonedToUtc('2026-03-08', '02:30', NY), NY).hour).toBe(3);
    expect(zonedToUtc('2026-11-01', '01:30', NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('reads the wall clock and offset at an instant', () => {
    expect(wallClock(new Date('2026-12-01T04:30:00Z'), NY)).toEqual({
      date: '2026-11-30',
      hour: 23,
      minute: 30,
      second: 0,
    });
    expect(wallClock(new Date('2026-12-01T05:30:00Z'), NY).date).toBe('2026-12-01');
    expect(zoneOffsetMinutes(new Date('2026-12-01T12:00:00Z'), NY)).toBe(-300);
  });

  it('finds the site week for any week start day', () => {
    expect(weekStartOf('2026-11-27', 0)).toBe('2026-11-22');
    expect(weekStartOf('2026-11-22', 0)).toBe('2026-11-22');
    expect(weekStartOf('2026-11-27', 1)).toBe('2026-11-23');
    expect(weekStartOf('2026-11-22', 1)).toBe('2026-11-16');
    expect(weekDates('2026-11-22')).toEqual([
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
    ]);
  });

  it('parses and shows clock times', () => {
    expect(parseClock('06:00:00')).toBe(360);
    expect(parseClock('25:00')).toBeNull();
    expect(formatTimeOfDay('14:30:00')).toBe('2:30 PM');
    expect(formatTimeOfDay('00:05')).toBe('12:05 AM');
  });
});

import { describe, expect, it } from 'vitest';
import {
  ANYTIME_GREETINGS,
  TIME_GREETINGS,
  dayPartOf,
  firstNameOf,
  localTime,
  pickGreeting,
} from './greetings';

// Tuesday 2026-12-01 at 14:30 UTC.
const TUESDAY_AFTERNOON_UTC = new Date('2026-12-01T14:30:00Z');

describe('greetings', () => {
  it('has twenty greetings in all, none repeated', () => {
    const all = [...Object.values(TIME_GREETINGS), ...ANYTIME_GREETINGS];
    expect(all).toHaveLength(20);
    expect(new Set(all).size).toBe(20);
  });

  it('splits the day into morning, afternoon, evening and night', () => {
    expect(dayPartOf(4)).toBe('night');
    expect(dayPartOf(5)).toBe('morning');
    expect(dayPartOf(11)).toBe('morning');
    expect(dayPartOf(12)).toBe('afternoon');
    expect(dayPartOf(17)).toBe('evening');
    expect(dayPartOf(22)).toBe('night');
    expect(dayPartOf(0)).toBe('night');
  });

  it('reads the hour and weekday in the given time zone', () => {
    expect(localTime(TUESDAY_AFTERNOON_UTC, 'UTC')).toEqual({ hour: 14, weekday: 'Tuesday' });
    expect(localTime(TUESDAY_AFTERNOON_UTC, 'America/Chicago')).toEqual({ hour: 8, weekday: 'Tuesday' });
    expect(localTime(TUESDAY_AFTERNOON_UTC, 'Asia/Tokyo')).toEqual({ hour: 23, weekday: 'Tuesday' });
  });

  it('falls back to UTC for a zone it does not know', () => {
    expect(localTime(TUESDAY_AFTERNOON_UTC, 'Not/AZone')).toEqual({ hour: 14, weekday: 'Tuesday' });
  });

  it('offers only the greeting for the current part of the day', () => {
    expect(pickGreeting(TUESDAY_AFTERNOON_UTC, 'America/Chicago', () => 0)).toBe('Good morning');
    expect(pickGreeting(TUESDAY_AFTERNOON_UTC, 'UTC', () => 0)).toBe('Good afternoon');
    expect(pickGreeting(TUESDAY_AFTERNOON_UTC, 'Asia/Tokyo', () => 0)).toBe('Up late');
  });

  it('fills in the weekday', () => {
    expect(pickGreeting(TUESDAY_AFTERNOON_UTC, 'UTC', () => 0.9999)).toBe('Happy Tuesday');
  });

  it('never picks past the end of the list', () => {
    expect(ANYTIME_GREETINGS).toContain(pickGreeting(TUESDAY_AFTERNOON_UTC, 'UTC', () => 0.5));
  });

  it('takes the first word of a name', () => {
    expect(firstNameOf('Mike Lunsford')).toBe('Mike');
    expect(firstNameOf('  Maya  ')).toBe('Maya');
    expect(firstNameOf('')).toBeNull();
    expect(firstNameOf(null)).toBeNull();
  });
});

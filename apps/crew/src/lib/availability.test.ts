import { describe, expect, it } from 'vitest';
import {
  availabilityProblem,
  availabilitySummary,
  dayLabel,
  minuteLabel,
  patternHolds,
  type Availability,
} from './availability';

// 2026-12-07 is a Monday, 2026-12-12 a Saturday, 2026-12-13 a Sunday.
const weekdays: Availability = {
  days: [1, 2, 3, 4, 5]
    .map((weekday) => ({
      weekday,
      available: true,
      fromMinute: weekday === 2 ? 360 : null,
      toMinute: weekday === 2 ? 840 : null,
    }))
    .concat([{ weekday: 6, available: false, fromMinute: null, toMinute: null }]),
  until: null,
};

describe('availability', () => {
  it('labels minutes and days in plain words', () => {
    expect(minuteLabel(360)).toBe('6:00 AM');
    expect(minuteLabel(870)).toBe('2:30 PM');
    expect(minuteLabel(0)).toBe('12:00 AM');
    expect(minuteLabel(1440)).toBe('midnight');
    expect(dayLabel({ weekday: 6, available: false, fromMinute: null, toMinute: null })).toBe('Saturday off');
    expect(dayLabel({ weekday: 2, available: true, fromMinute: 360, toMinute: 840 })).toBe(
      'Tuesday 6:00 AM to 2:00 PM',
    );
  });

  it('treats a person who gave nothing as free', () => {
    expect(availabilityProblem(null, '2026-12-12', 360, 870)).toBeNull();
    expect(availabilityProblem({ days: [], until: null }, '2026-12-12', 360, 870)).toBeNull();
    expect(availabilitySummary(null)).toBe('Free any time (nothing given)');
  });

  it('finds a day off, a missing day and hours outside the window', () => {
    expect(availabilityProblem(weekdays, '2026-12-07', 360, 870)).toBeNull();
    expect(availabilityProblem(weekdays, '2026-12-12', 360, 870)).toBe('Cannot work Saturdays.');
    expect(availabilityProblem(weekdays, '2026-12-13', 360, 870)).toBe('Did not say they can work Sundays.');
    expect(availabilityProblem(weekdays, '2026-12-08', 360, 840)).toBeNull();
    expect(availabilityProblem(weekdays, '2026-12-08', 360, 870)).toBe(
      'Can work Tuesdays 6:00 AM to 2:00 PM only.',
    );
  });

  it('stops holding after its last day', () => {
    const until = { ...weekdays, until: '2026-12-10' };
    expect(patternHolds(until, '2026-12-10')).toBe(true);
    expect(availabilityProblem(until, '2026-12-12', 360, 870)).toBeNull();
  });
});

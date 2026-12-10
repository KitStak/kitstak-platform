import { describe, expect, it } from 'vitest';
import { buildWeekCard, type CardPunch } from './card';
import { CALIFORNIA, FEDERAL, type RuleSet } from './presets';
import { hoursText } from './round';
import { zonedToUtc } from './zone';

const CHI = 'America/Chicago';
let n = 0;
const punch = (
  date: string,
  kind: CardPunch['kind'],
  time: string,
  extra: Partial<CardPunch> = {},
): CardPunch => ({
  id: `c${(n += 1)}`,
  kind,
  breakKind: kind === 'break_start' ? 'meal' : null,
  at: new Date(
    zonedToUtc(date, time.slice(0, 5), CHI).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0),
  ),
  areaId: null,
  pulseJobId: null,
  workDate: date,
  siteId: 'S',
  ...extra,
});
const shift = (date: string, start: string, end: string) => [
  punch(date, 'in', start),
  punch(date, 'break_start', '11:00'),
  punch(date, 'break_end', '11:30'),
  punch(date, 'out', end),
];

describe('time cards (SPEC 4.6)', () => {
  it('exact rounding: 6:58:40 to 15:02:10 with no break is 484 minutes', () => {
    const card = buildWeekCard({
      weekStart: '2026-11-29',
      timeZone: CHI,
      rules: FEDERAL,
      punches: [punch('2026-11-30', 'in', '06:58:40'), punch('2026-11-30', 'out', '15:02:10')],
    });
    expect(card.days[0]!.workedMinutes).toBe(484);
  });

  it('worker_favor rounding shows both times and counts from the rounded ones', () => {
    const rules: RuleSet = { ...FEDERAL, roundingMode: 'worker_favor', roundIncrementMinutes: 15 };
    const card = buildWeekCard({
      weekStart: '2026-11-29',
      timeZone: CHI,
      rules,
      punches: [punch('2026-11-30', 'in', '06:58'), punch('2026-11-30', 'out', '15:02')],
    });
    const day = card.days[0]!;
    expect(day.firstIn!.getTime()).not.toBe(day.roundedIn!.getTime());
    expect(day.workedMinutes).toBe(8 * 60 + 30);
  });

  it('the Federal week from punches: 40.00 regular, 2.50 overtime', () => {
    const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    const card = buildWeekCard({
      weekStart: '2026-11-29',
      timeZone: CHI,
      rules: FEDERAL,
      punches: days.flatMap((date) => shift(date, '07:00', '16:00')),
    });
    expect([hoursText(card.regularMinutes), hoursText(card.otMinutes)]).toEqual(['40.00', '2.50']);
  });

  it('the California week from punches: 40.00, 12.00 and 1.00', () => {
    const punches = [
      ...shift('2026-11-30', '06:00', '16:30'),
      ...shift('2026-12-01', '06:00', '19:30'),
      ...shift('2026-12-02', '07:00', '15:30'),
      ...shift('2026-12-03', '07:00', '15:30'),
      ...shift('2026-12-04', '07:00', '15:30'),
      punch('2026-12-05', 'in', '07:00'),
      punch('2026-12-05', 'out', '13:00'),
    ];
    const card = buildWeekCard({ weekStart: '2026-11-29', timeZone: CHI, rules: CALIFORNIA, punches });
    expect([hoursText(card.regularMinutes), hoursText(card.otMinutes), hoursText(card.dtMinutes)]).toEqual([
      '40.00',
      '12.00',
      '1.00',
    ]);
    // The 13 hour day took one meal, so its second meal (due by 10 hours worked) is missed. The 6 hour Saturday took no meal.
    expect(card.days.map((day) => day.breakChecks.map((check) => `${check.flag}:${check.nth}`))).toEqual([
      [],
      ['meal_missed:2'],
      [],
      [],
      [],
      ['meal_missed:1'],
    ]);
  });

  it('exceptions: missing out blocks, meal missed and no shift warn', () => {
    const card = buildWeekCard({
      weekStart: '2026-11-29',
      timeZone: CHI,
      rules: CALIFORNIA,
      shiftDates: new Set(['2026-11-30']),
      punches: [
        punch('2026-11-30', 'in', '07:00'),
        punch('2026-12-01', 'in', '07:00'),
        punch('2026-12-01', 'out', '15:00', { verified: false }),
      ],
    });
    expect(card.days[0]!.exceptions).toEqual(['missing_out']);
    expect(card.days[0]!.workedMinutes).toBe(0);
    expect(card.days[1]!.exceptions).toEqual(['meal_missed', 'no_shift', 'unverified']);
    expect(card.blocking).toBe(2);
  });

  it('a night shift across midnight counts on its work date', () => {
    const card = buildWeekCard({
      weekStart: '2026-11-29',
      timeZone: CHI,
      rules: FEDERAL,
      punches: [
        punch('2026-12-01', 'in', '22:00'),
        { ...punch('2026-12-02', 'out', '06:00'), workDate: '2026-12-01' },
      ],
    });
    expect(card.days.map((day) => [day.workDate, day.workedMinutes])).toEqual([['2026-12-01', 480]]);
  });
});

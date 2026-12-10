import { describe, expect, it } from 'vitest';
import {
  buildHoursFile,
  hours100Text,
  hoursColumns,
  hoursHashInput,
  isoLocal,
  sumDayHours100,
  type HoursDay,
  type HoursPerson,
  type HoursSite,
} from './hours';
import { splitWeek } from './overtime';
import { CALIFORNIA, FEDERAL, type RuleSet } from './presets';
import { weekDates, zonedToUtc } from './zone';

const WEEK = '2026-11-22'; // Sunday
const PERSON: HoursPerson = {
  id: 'p1',
  number: '1001',
  payrollId: 'PR-77',
  firstName: 'Maria',
  lastName: 'Lopez',
  kind: 'employee',
  agency: '',
  laborClass: 'PICK',
  payType: 'hourly',
};
const SITE: HoursSite = { id: 's1', code: 'MLT1', timezone: 'America/New_York' };

/** A week of days for one person from worked hours per weekday (Sunday first), split by the rules. */
function weekOf(hours: readonly number[], rules: RuleSet, personId = 'p1'): HoursDay[] {
  const dates = weekDates(WEEK);
  const split = splitWeek(
    dates.map((date, index) => ({ date, workedMinutes: Math.round((hours[index] ?? 0) * 60) })),
    rules,
  );
  return dates
    .map((date, index) => ({ date, index }))
    .filter(({ index }) => (hours[index] ?? 0) > 0)
    .map(({ date, index }) => {
      const day = split.days[index]!;
      return {
        personId,
        siteId: 's1',
        weekStart: WEEK,
        workDate: date,
        workedMinutes: day.workedMinutes,
        regularMinutes: day.regularMinutes,
        otMinutes: day.otMinutes,
        dtMinutes: day.dtMinutes,
        unpaidBreakMinutes: 30,
        timeOffMinutes: {},
        firstIn: zonedToUtc(date, '06:00', 'America/New_York'),
        lastOut: zonedToUtc(date, '15:00', 'America/New_York'),
      };
    });
}

const file = (days: readonly HoursDay[], layout: 'generic_week' | 'generic_day', withPayType = true) =>
  buildHoursFile({
    layout,
    days,
    people: new Map([
      [PERSON.id, PERSON],
      ['p2', { ...PERSON, id: 'p2', number: '1002', firstName: 'Ann', lastName: 'Baker' }],
    ]),
    sites: new Map([[SITE.id, SITE]]),
    approvals: [
      {
        siteId: 's1',
        weekStart: WEEK,
        approvedBy: 'Dana Castillo',
        approvedAt: new Date('2026-11-30T14:05:00Z'),
      },
    ],
    withPayType,
  });

describe('time/hours (SPEC 4.1 and 7.1)', () => {
  it('writes hundredths as hours with two decimals', () => {
    expect(hours100Text(850)).toBe('8.50');
    expect(hours100Text(5)).toBe('0.05');
    expect(hours100Text(0)).toBe('0.00');
    expect(hours100Text(-250)).toBe('-2.50');
  });

  it('converts each day once, then adds: five days of 7 minutes is 0.60, not 0.58', () => {
    expect(sumDayHours100([7, 7, 7, 7, 7])).toBe(60);
    expect(sumDayHours100([35])).toBe(58);
  });

  it('Federal example by week: 40.00 regular and 2.50 overtime, 42.50 total', () => {
    const out = file(weekOf([0, 8.5, 8.5, 8.5, 8.5, 8.5, 0], FEDERAL), 'generic_week');
    expect(out.rows).toHaveLength(1);
    const cells = out.rows[0]!.cells;
    expect([cells.regular_hours, cells.overtime_hours, cells.double_time_hours, cells.total_hours]).toEqual([
      '40.00',
      '2.50',
      '0.00',
      '42.50',
    ]);
    expect(cells.week_start).toBe('2026-11-22');
    expect(cells.week_end).toBe('2026-11-28');
    expect(cells.payroll_id).toBe('PR-77');
    expect(cells.approved_by).toBe('Dana Castillo');
    expect(cells.approved_at).toBe('2026-11-30T09:05:00-05:00');
  });

  it('Federal example by day: Monday to Thursday 8.50 regular, Friday 6.00 regular and 2.50 overtime, and the rows add up to the week', () => {
    const days = weekOf([0, 8.5, 8.5, 8.5, 8.5, 8.5, 0], FEDERAL);
    const out = file(days, 'generic_day');
    expect(
      out.rows.map((row) => [row.cells.work_date, row.cells.regular_hours, row.cells.overtime_hours]),
    ).toEqual([
      ['2026-11-23', '8.50', '0.00'],
      ['2026-11-24', '8.50', '0.00'],
      ['2026-11-25', '8.50', '0.00'],
      ['2026-11-26', '8.50', '0.00'],
      ['2026-11-27', '6.00', '2.50'],
    ]);
    expect(out.rows[0]!.cells.first_in).toBe('2026-11-23T06:00:00-05:00');
    expect(out.rows[0]!.cells.unpaid_break_hours).toBe('0.50');
    const week = file(days, 'generic_week');
    expect(out.totals).toEqual(week.totals);
    expect(hours100Text(out.totals.total)).toBe('42.50');
  });

  it('California example: 40.00 regular, 12.00 overtime, 1.00 double time', () => {
    const out = file(weekOf([0, 10, 13, 8, 8, 8, 6], CALIFORNIA), 'generic_week');
    const cells = out.rows[0]!.cells;
    expect([cells.regular_hours, cells.overtime_hours, cells.double_time_hours, cells.total_hours]).toEqual([
      '40.00',
      '12.00',
      '1.00',
      '53.00',
    ]);
  });

  it('a file total is the sum of its rows, to the cent of an hour', () => {
    const days = [
      ...weekOf([0, 8.1167, 7.9833, 8.0167, 8.4, 9.2833, 0], FEDERAL),
      ...weekOf([4.0167, 0, 0, 0, 0, 0, 3.9833], FEDERAL, 'p2'),
    ];
    const out = file(days, 'generic_week');
    const sum = out.rows.reduce((total, row) => total + Math.round(Number(row.cells.total_hours) * 100), 0);
    expect(sum).toBe(out.totals.total);
    expect(out.rows.map((row) => row.cells.last_name)).toEqual(['Baker', 'Lopez']);
  });

  it('the columns follow 7.1, with no wage column and pay type dropped for a reader without pay', () => {
    expect(hoursColumns('generic_week', { withPayType: true })).toEqual([
      'employee_number',
      'payroll_id',
      'first_name',
      'last_name',
      'kind',
      'agency',
      'site_code',
      'labor_class',
      'pay_type',
      'week_start',
      'week_end',
      'regular_hours',
      'overtime_hours',
      'double_time_hours',
      'total_hours',
      'approved_by',
      'approved_at',
    ]);
    expect(hoursColumns('generic_day', { withPayType: false, paidTypes: ['PTO'] })).toEqual([
      'employee_number',
      'payroll_id',
      'first_name',
      'last_name',
      'kind',
      'agency',
      'site_code',
      'labor_class',
      'week_start',
      'week_end',
      'work_date',
      'first_in',
      'last_out',
      'regular_hours',
      'overtime_hours',
      'double_time_hours',
      'unpaid_break_hours',
      'pto_hours',
      'total_hours',
      'approved_by',
      'approved_at',
    ]);
    const out = file(weekOf([0, 8, 0, 0, 0, 0, 0], FEDERAL), 'generic_week', false);
    expect(out.columns).not.toContain('pay_type');
    expect(out.rows[0]!.cells.pay_type).toBeUndefined();
    expect(out.columns.some((column) => /wage|rate|pay_cents/.test(column))).toBe(false);
  });

  it('paid time off types become their own columns and count in the total', () => {
    const [day] = weekOf([0, 4, 0, 0, 0, 0, 0], FEDERAL);
    const out = buildHoursFile({
      layout: 'generic_week',
      days: [{ ...day!, timeOffMinutes: { PTO: 240 } }],
      people: new Map([[PERSON.id, PERSON]]),
      sites: new Map([[SITE.id, SITE]]),
      approvals: [],
      paidTypes: ['PTO'],
      withPayType: true,
    });
    expect(out.rows[0]!.cells.pto_hours).toBe('4.00');
    expect(out.rows[0]!.cells.total_hours).toBe('8.00');
  });

  it('the hash text does not care about order and changes when a minute moves', () => {
    const days = weekOf([0, 8.5, 8.5, 0, 0, 0, 0], FEDERAL);
    expect(hoursHashInput(days)).toBe(hoursHashInput([...days].reverse()));
    const moved = days.map((day, index) =>
      index === 0 ? { ...day, regularMinutes: day.regularMinutes - 1, otMinutes: day.otMinutes + 1 } : day,
    );
    expect(hoursHashInput(moved)).not.toBe(hoursHashInput(days));
    expect(hoursHashInput(days.map((day) => ({ ...day, exceptions: ['meal_short'] })))).not.toBe(
      hoursHashInput(days),
    );
  });

  it('writes a moment on the site clock with its offset, in winter and in summer', () => {
    expect(isoLocal(new Date('2026-11-23T11:58:00Z'), 'America/New_York')).toBe('2026-11-23T06:58:00-05:00');
    expect(isoLocal(new Date('2026-07-01T11:58:30Z'), 'America/New_York')).toBe('2026-07-01T07:58:30-04:00');
    expect(isoLocal(null, 'America/New_York')).toBe('');
  });
});

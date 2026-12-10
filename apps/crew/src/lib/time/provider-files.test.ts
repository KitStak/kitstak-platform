import { describe, expect, it } from 'vitest';
import { buildHoursFile, type HoursDay, type HoursPerson, type HoursSite } from './hours';
import { splitWeek } from './overtime';
import { CALIFORNIA, FEDERAL, type RuleSet } from './presets';
import {
  buildProviderFile,
  cleanCode,
  codesFor,
  isProviderLayout,
  missingForProvider,
  providerColumns,
  readSavedCodes,
  type ProviderLayout,
} from './provider-files';
import { weekDates } from './zone';

const WEEK = '2026-11-22';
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
const OTHER: HoursPerson = {
  ...PERSON,
  id: 'p2',
  number: '1002',
  payrollId: '',
  firstName: 'Ann',
  lastName: 'Baker',
};
const SITE: HoursSite = { id: 's1', code: 'MLT1', timezone: 'America/Los_Angeles' };

function weekOf(
  hours: readonly number[],
  rules: RuleSet,
  personId = 'p1',
  timeOff: Readonly<Record<number, Record<string, number>>> = {},
): HoursDay[] {
  const dates = weekDates(WEEK);
  const split = splitWeek(
    dates.map((date, index) => ({ date, workedMinutes: Math.round((hours[index] ?? 0) * 60) })),
    rules,
  );
  return dates
    .map((date, index) => ({ date, index }))
    .filter(({ index }) => (hours[index] ?? 0) > 0 || timeOff[index])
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
        timeOffMinutes: timeOff[index] ?? {},
        firstIn: null,
        lastOut: null,
      };
    });
}

const people = new Map([
  [PERSON.id, PERSON],
  [OTHER.id, OTHER],
]);
const sites = new Map([[SITE.id, SITE]]);
const saved = readSavedCodes({ adpCompanyCode: '3AB', paychexClientId: '12345678' });

function build(layout: ProviderLayout, days: readonly HoursDay[], paidTypes: readonly string[] = ['PTO']) {
  return buildProviderFile({
    layout,
    days,
    people,
    sites,
    paidTypes,
    codes: codesFor(layout, saved, paidTypes),
  });
}

/** California week: 10, 13, 8, 8, 8 and a 6 hour Saturday, plus 8 hours of PTO on Sunday. */
const CA_DAYS = weekOf([0, 10, 13, 8, 8, 8, 6], CALIFORNIA, 'p1', { 0: { PTO: 480 } });
const generic = buildHoursFile({
  layout: 'generic_week',
  days: CA_DAYS,
  people,
  sites,
  approvals: [],
  paidTypes: ['PTO'],
  withPayType: false,
});

describe('payroll provider files', () => {
  it('knows the provider layouts', () => {
    expect(isProviderLayout('adp_wfn')).toBe(true);
    expect(isProviderLayout('generic_week')).toBe(false);
  });

  for (const layout of ['adp_wfn', 'paychex_flex', 'gusto', 'qbo_payroll'] as const) {
    it(`${layout}: adds up to the same hours as the timesheet file`, () => {
      const out = build(layout, CA_DAYS);
      expect(out.totals.total).toBe(generic.totals.total);
      expect(out.totals.regular).toBe(generic.totals.regular);
      expect(out.totals.overtime).toBe(generic.totals.overtime);
      expect(out.totals.doubleTime).toBe(generic.totals.doubleTime);
      expect(out.totals.timeOff.PTO).toBe(800);
      expect(out.rows.reduce((sum, row) => sum + row.hours.total, 0)).toBe(generic.totals.total);
    });
  }

  it('ADP: a main row of regular and overtime, then one Hours 3 row each for double time and PTO', () => {
    const out = build('adp_wfn', CA_DAYS);
    expect(out.columns).toEqual([
      'Co Code',
      'Batch ID',
      'File #',
      'Reg Hours',
      'O/T Hours',
      'Hours 3 Code',
      'Hours 3 Amount',
    ]);
    expect(out.rows.map((row) => row.cells)).toEqual([
      {
        'Co Code': '3AB',
        'Batch ID': 'CREW',
        'File #': 'PR-77',
        'Reg Hours': '40.00',
        'O/T Hours': '12.00',
        'Hours 3 Code': '',
        'Hours 3 Amount': '',
      },
      {
        'Co Code': '3AB',
        'Batch ID': 'CREW',
        'File #': 'PR-77',
        'Reg Hours': '',
        'O/T Hours': '',
        'Hours 3 Code': 'DBL',
        'Hours 3 Amount': '1.00',
      },
      {
        'Co Code': '3AB',
        'Batch ID': 'CREW',
        'File #': 'PR-77',
        'Reg Hours': '',
        'O/T Hours': '',
        'Hours 3 Code': 'PTO',
        'Hours 3 Amount': '8.00',
      },
    ]);
  });

  it('Paychex: one row per pay component, dated the last day of the week, with the employee number when there is no payroll id', () => {
    const out = build('paychex_flex', weekOf([0, 8, 8, 8, 8, 8, 2], FEDERAL, 'p2'), []);
    expect(
      out.rows.map((row) => [
        row.cells['Worker ID'],
        row.cells['Pay Component'],
        row.cells.Hours,
        row.cells['Line Date'],
      ]),
    ).toEqual([
      ['1002', 'Hourly', '40.00', '2026-11-28'],
      ['1002', 'Overtime', '2.00', '2026-11-28'],
    ]);
  });

  it('Gusto: one row per person and week, a column for each kind of hours, saved codes as the headers', () => {
    const codes = codesFor('gusto', readSavedCodes({ timeOff: { PTO: 'vacation_hours' } }), ['PTO']);
    expect(providerColumns('gusto', codes, ['PTO'])).toEqual([
      'first_name',
      'last_name',
      'employee_id',
      'regular_hours',
      'overtime_hours',
      'double_overtime_hours',
      'vacation_hours',
    ]);
    const out = buildProviderFile({
      layout: 'gusto',
      days: CA_DAYS,
      people,
      sites,
      paidTypes: ['PTO'],
      codes,
    });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.cells).toMatchObject({
      employee_id: 'PR-77',
      regular_hours: '40.00',
      overtime_hours: '12.00',
      double_overtime_hours: '1.00',
      vacation_hours: '8.00',
    });
  });

  it('QuickBooks: one row per person, day and pay item', () => {
    const out = build('qbo_payroll', weekOf([0, 10, 0, 0, 0, 0, 0], CALIFORNIA), []);
    expect(out.rows.map((row) => row.cells)).toEqual([
      { Employee: 'Maria Lopez', Date: '2026-11-23', 'Pay Item': 'Hourly', Hours: '8.00' },
      { Employee: 'Maria Lopez', Date: '2026-11-23', 'Pay Item': 'Overtime Hourly', Hours: '2.00' },
    ]);
  });

  it('says what is missing before an ADP or Paychex file is made', () => {
    const none = readSavedCodes({});
    expect(missingForProvider('adp_wfn', codesFor('adp_wfn', none, []))).toMatch(/ADP company code/);
    expect(missingForProvider('paychex_flex', codesFor('paychex_flex', none, []))).toMatch(
      /Paychex client ID/,
    );
    expect(missingForProvider('gusto', codesFor('gusto', none, []))).toBeNull();
  });

  it('cleans typed codes and ignores what is not a code', () => {
    expect(cleanCode('  REG,"x"\n ')).toBe('REG x');
    expect(cleanCode(5)).toBe('');
    expect(readSavedCodes({ timeOff: { pto: 'P', SICK: '  ', PTO: 'P1' }, regular: 7 })).toMatchObject({
      regular: '',
      timeOff: { PTO: 'P1' },
    });
    expect(readSavedCodes(null).timeOff).toEqual({});
  });
});

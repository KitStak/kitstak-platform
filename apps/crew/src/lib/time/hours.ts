/**
 * Hours for people and files (docs/crew/SPEC.md 4.1 and 7.1). Inside Crew time is whole minutes. Hours
 * that are shown or sent anywhere are hundredths of an hour, converted ONCE per person, day and bucket
 * (`hours100 = divRound(minutes * 100, 60)`); a week or a file total is the sum of those day values, so
 * every file adds up to its rows and the timesheet shows the same totals as the file, to the cent of an
 * hour. Also: the canonical text of a week that the hours hash is made from, and the payroll file layouts
 * (by week and by day). Pure module: no database, no clock.
 */
import { minutesToHours100 } from './round';
import { wallClock, zoneOffsetMinutes } from './zone';

/** `850` hundredths as `"8.50"`. */
export function hours100Text(hundredths: number): string {
  const sign = hundredths < 0 ? '-' : '';
  const value = Math.abs(Math.trunc(hundredths));
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/** The hours of one bucket over many days: each day converted once, then added. */
export function sumDayHours100(dayMinutes: Iterable<number>): number {
  let total = 0;
  for (const minutes of dayMinutes) total += minutesToHours100(minutes);
  return total;
}

/** One person's day as the timesheet and the files use it. */
export interface HoursDay {
  readonly personId: string;
  readonly siteId: string;
  readonly weekStart: string;
  readonly workDate: string;
  readonly workedMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly unpaidBreakMinutes: number;
  /** Paid time off minutes per time off type code (filled from Phase 5). */
  readonly timeOffMinutes: Readonly<Record<string, number>>;
  readonly firstIn: Date | null;
  readonly lastOut: Date | null;
}

/** The hundredths of each bucket of one day. */
export interface DayHours {
  readonly regular: number;
  readonly overtime: number;
  readonly doubleTime: number;
  readonly unpaidBreak: number;
  readonly timeOff: Readonly<Record<string, number>>;
  readonly total: number;
}

export function dayHours(
  day: Pick<HoursDay, 'regularMinutes' | 'otMinutes' | 'dtMinutes' | 'unpaidBreakMinutes' | 'timeOffMinutes'>,
  paidTypes: readonly string[] = [],
): DayHours {
  const regular = minutesToHours100(day.regularMinutes);
  const overtime = minutesToHours100(day.otMinutes);
  const doubleTime = minutesToHours100(day.dtMinutes);
  const timeOff: Record<string, number> = {};
  for (const code of paidTypes) timeOff[code] = minutesToHours100(day.timeOffMinutes[code] ?? 0);
  const total =
    regular + overtime + doubleTime + Object.values(timeOff).reduce((sum, value) => sum + value, 0);
  return {
    regular,
    overtime,
    doubleTime,
    unpaidBreak: minutesToHours100(day.unpaidBreakMinutes),
    timeOff,
    total,
  };
}

/** Adds day hours together (week rows, totals rows). */
export function addHours(list: readonly DayHours[], paidTypes: readonly string[] = []): DayHours {
  const timeOff: Record<string, number> = {};
  for (const code of paidTypes) timeOff[code] = list.reduce((sum, day) => sum + (day.timeOff[code] ?? 0), 0);
  return {
    regular: list.reduce((sum, day) => sum + day.regular, 0),
    overtime: list.reduce((sum, day) => sum + day.overtime, 0),
    doubleTime: list.reduce((sum, day) => sum + day.doubleTime, 0),
    unpaidBreak: list.reduce((sum, day) => sum + day.unpaidBreak, 0),
    timeOff,
    total: list.reduce((sum, day) => sum + day.total, 0),
  };
}

/**
 * The canonical text of a site and week's hours: one line per person and day, sorted. The server
 * hashes it (sha256). Any change to a minute bucket, an exception or a day gives a new hash, so an
 * approval and an export can tell a week that changed.
 */
export function hoursHashInput(
  days: readonly (Pick<
    HoursDay,
    | 'personId'
    | 'workDate'
    | 'workedMinutes'
    | 'regularMinutes'
    | 'otMinutes'
    | 'dtMinutes'
    | 'unpaidBreakMinutes'
    | 'timeOffMinutes'
  > & { readonly exceptions?: readonly string[] })[],
): string {
  return days
    .map((day) => {
      const off = Object.keys(day.timeOffMinutes)
        .sort()
        .map((code) => `${code}=${day.timeOffMinutes[code]}`)
        .join(',');
      return [
        day.personId,
        day.workDate,
        day.workedMinutes,
        day.regularMinutes,
        day.otMinutes,
        day.dtMinutes,
        day.unpaidBreakMinutes,
        off,
        [...(day.exceptions ?? [])].sort().join(','),
      ].join('|');
    })
    .sort()
    .join('\n');
}

/** A moment as `2026-11-23T06:58:00-05:00` on the site's wall clock (ISO with offset, SPEC 7). */
export function isoLocal(instant: Date | null | undefined, timeZone: string): string {
  if (!instant) return '';
  const wall = wallClock(instant, timeZone);
  const offset = zoneOffsetMinutes(instant, timeZone);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${wall.date}T${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The two generic layouts first, then the payroll provider files (`provider-files.ts`). */
export const PAYROLL_LAYOUTS = [
  'generic_week',
  'generic_day',
  'adp_wfn',
  'paychex_flex',
  'gusto',
  'qbo_payroll',
] as const;
export type PayrollLayout = (typeof PAYROLL_LAYOUTS)[number];
export type GenericLayout = 'generic_week' | 'generic_day';

export const PAYROLL_LAYOUT_LABELS: Readonly<Record<PayrollLayout, string>> = {
  generic_week: 'By week',
  generic_day: 'By day',
  adp_wfn: 'ADP Workforce Now',
  paychex_flex: 'Paychex Flex',
  gusto: 'Gusto',
  qbo_payroll: 'QuickBooks Online Payroll',
};

export const PAYROLL_LAYOUT_DESCRIPTIONS: Readonly<Record<PayrollLayout, string>> = {
  generic_week: 'One row per person and week. Most payroll services take this one.',
  generic_day: 'One row per person and day, with the first clock in and last clock out.',
  adp_wfn:
    'The ADP paydata import: regular and overtime hours, plus a row for each other kind of hours. Needs your company code.',
  paychex_flex:
    'The Paychex Flex hours import: one row per person, week and pay component. Needs your client ID.',
  gusto: 'The Gusto hours import: one row per person and week, one column per kind of hours.',
  qbo_payroll: 'The QuickBooks Online Payroll timesheet import: one row per person, day and pay item.',
};

/** A person as the files show them. `payType` is null when the reader may not see pay (the column is dropped). */
export interface HoursPerson {
  readonly id: string;
  readonly number: string;
  readonly payrollId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly kind: string;
  readonly agency: string;
  readonly laborClass: string;
  readonly payType: string | null;
}

export interface HoursSite {
  readonly id: string;
  readonly code: string;
  readonly timezone: string;
}

export interface HoursApproval {
  readonly siteId: string;
  readonly weekStart: string;
  readonly approvedBy: string;
  readonly approvedAt: Date | null;
}

export interface HoursFileInput {
  readonly layout: GenericLayout;
  readonly days: readonly HoursDay[];
  readonly people: ReadonlyMap<string, HoursPerson>;
  readonly sites: ReadonlyMap<string, HoursSite>;
  readonly approvals: readonly HoursApproval[];
  /** Paid time off type codes, one `<code>_hours` column each (Phase 5 fills them). */
  readonly paidTypes?: readonly string[];
  /** False drops `pay_type` (SPEC 3.3: exports drop the columns a reader may not see). */
  readonly withPayType: boolean;
}

export interface HoursFileRow {
  readonly cells: Readonly<Record<string, string>>;
  readonly hours: DayHours;
  readonly personId: string;
  readonly siteId: string;
  readonly weekStart: string;
  readonly workDate: string | null;
}

export interface HoursFile {
  readonly columns: readonly string[];
  readonly rows: readonly HoursFileRow[];
  readonly totals: DayHours;
  readonly totalMinutes: number;
}

/** The columns of a layout, in file order (SPEC 7.1). */
export function hoursColumns(
  layout: GenericLayout,
  options: { readonly paidTypes?: readonly string[]; readonly withPayType: boolean },
): string[] {
  const head = [
    'employee_number',
    'payroll_id',
    'first_name',
    'last_name',
    'kind',
    'agency',
    'site_code',
    'labor_class',
    ...(options.withPayType ? ['pay_type'] : []),
    'week_start',
    'week_end',
  ];
  const day = layout === 'generic_day' ? ['work_date', 'first_in', 'last_out'] : [];
  const buckets = [
    'regular_hours',
    'overtime_hours',
    'double_time_hours',
    ...(layout === 'generic_day' ? ['unpaid_break_hours'] : []),
  ];
  const off = (options.paidTypes ?? []).map((code) => `${code.toLowerCase()}_hours`);
  return [...head, ...day, ...buckets, ...off, 'total_hours', 'approved_by', 'approved_at'];
}

const weekEndOf = (weekStart: string): string => {
  const [y, m, d] = weekStart.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);
};

/**
 * The payroll file: by week, one row per person, site and week (the labor class is the person's); by
 * day, one row per person and day. Rows sort by week, site, last name, first name, number, then date.
 * Only the days handed in are used: the caller passes approved weeks only.
 */
export function buildHoursFile(input: HoursFileInput): HoursFile {
  const paidTypes = input.paidTypes ?? [];
  const columns = hoursColumns(input.layout, { paidTypes, withPayType: input.withPayType });
  const approvalOf = (siteId: string, weekStart: string) =>
    input.approvals.find((entry) => entry.siteId === siteId && entry.weekStart === weekStart) ?? null;
  const groups = new Map<string, HoursDay[]>();
  for (const day of input.days) {
    const key =
      input.layout === 'generic_week'
        ? `${day.weekStart}|${day.siteId}|${day.personId}`
        : `${day.weekStart}|${day.siteId}|${day.personId}|${day.workDate}`;
    const list = groups.get(key) ?? [];
    list.push(day);
    groups.set(key, list);
  }
  const rows: HoursFileRow[] = [];
  for (const list of groups.values()) {
    const first = list[0]!;
    const person = input.people.get(first.personId);
    const site = input.sites.get(first.siteId);
    if (!person || !site) continue;
    const approval = approvalOf(first.siteId, first.weekStart);
    const hours = addHours(
      list.map((day) => dayHours(day, paidTypes)),
      paidTypes,
    );
    const cells: Record<string, string> = {
      employee_number: person.number,
      payroll_id: person.payrollId,
      first_name: person.firstName,
      last_name: person.lastName,
      kind: person.kind,
      agency: person.agency,
      site_code: site.code,
      labor_class: person.laborClass,
      week_start: first.weekStart,
      week_end: weekEndOf(first.weekStart),
      regular_hours: hours100Text(hours.regular),
      overtime_hours: hours100Text(hours.overtime),
      double_time_hours: hours100Text(hours.doubleTime),
      total_hours: hours100Text(hours.total),
      approved_by: approval?.approvedBy ?? '',
      approved_at: isoLocal(approval?.approvedAt, site.timezone),
    };
    if (input.withPayType) cells.pay_type = person.payType ?? '';
    for (const code of paidTypes)
      cells[`${code.toLowerCase()}_hours`] = hours100Text(hours.timeOff[code] ?? 0);
    if (input.layout === 'generic_day') {
      cells.work_date = first.workDate;
      cells.first_in = isoLocal(first.firstIn, site.timezone);
      cells.last_out = isoLocal(first.lastOut, site.timezone);
      cells.unpaid_break_hours = hours100Text(hours.unpaidBreak);
    }
    rows.push({
      cells,
      hours,
      personId: first.personId,
      siteId: first.siteId,
      weekStart: first.weekStart,
      workDate: input.layout === 'generic_day' ? first.workDate : null,
    });
  }
  rows.sort(
    (a, b) =>
      a.weekStart.localeCompare(b.weekStart) ||
      (a.cells.site_code ?? '').localeCompare(b.cells.site_code ?? '') ||
      (a.cells.last_name ?? '').localeCompare(b.cells.last_name ?? '') ||
      (a.cells.first_name ?? '').localeCompare(b.cells.first_name ?? '') ||
      (a.cells.employee_number ?? '').localeCompare(b.cells.employee_number ?? '') ||
      (a.workDate ?? '').localeCompare(b.workDate ?? ''),
  );
  return {
    columns,
    rows,
    totals: addHours(
      rows.map((row) => row.hours),
      paidTypes,
    ),
    totalMinutes: input.days.reduce((sum, day) => sum + day.workedMinutes, 0),
  };
}

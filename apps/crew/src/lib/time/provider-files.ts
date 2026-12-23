/**
 * Payroll provider files (round 2 review: "the only choices are By week and By day"). Four layouts next to
 * the two generic ones, built from the same approved days and the same hours math as `hours.ts` (each
 * bucket converted once per person and day, then added), so every file adds up to the timesheet:
 *
 *   adp_wfn       ADP Workforce Now paydata import: Co Code, Batch ID, File #, Reg Hours, O/T Hours, and a
 *                 Hours 3 Code and Amount row for double time and each paid time off type.
 *   paychex_flex  Paychex Flex hours import: one row per worker, week and pay component.
 *   gusto         Gusto hours import: one row per employee and week, one column per kind of hours.
 *   qbo_payroll   QuickBooks Online Payroll timesheet import: one row per employee, day and pay item.
 *
 * The earning code (pay component, pay item) of each bucket comes from the workspace's saved codes
 * (`settings.payroll_codes`), with the provider's usual names as defaults. Hours only, never pay.
 * These follow each provider's published import columns; payroll should run one test import first.
 * Pure module: no database, no clock.
 */
import { cutText } from '@kitstak/contracts/cut-text';
import {
  addHours,
  dayHours,
  hours100Text,
  type DayHours,
  type HoursDay,
  type HoursFile,
  type HoursFileRow,
  type HoursPerson,
  type HoursSite,
} from './hours';

export const PROVIDER_LAYOUTS = ['adp_wfn', 'paychex_flex', 'gusto', 'qbo_payroll'] as const;
export type ProviderLayout = (typeof PROVIDER_LAYOUTS)[number];
export const isProviderLayout = (layout: string): layout is ProviderLayout =>
  (PROVIDER_LAYOUTS as readonly string[]).includes(layout);

/** The provider names people know, for the layout picker and the earning codes panel. */
export const PROVIDER_NAMES: Readonly<Record<ProviderLayout, string>> = {
  adp_wfn: 'ADP Workforce Now',
  paychex_flex: 'Paychex Flex',
  gusto: 'Gusto',
  qbo_payroll: 'QuickBooks Online Payroll',
};

/** What a workspace saves (every field optional; a blank one uses the provider default). */
export interface SavedPayrollCodes {
  readonly regular?: string;
  readonly overtime?: string;
  readonly doubleTime?: string;
  /** Time off type code (PTO, SICK) to the provider's code for it. */
  readonly timeOff?: Readonly<Record<string, string>>;
  readonly adpCompanyCode?: string;
  readonly adpBatchId?: string;
  readonly paychexClientId?: string;
}

/** The codes a file is built with, every field filled. */
export interface PayrollCodes {
  readonly regular: string;
  readonly overtime: string;
  readonly doubleTime: string;
  readonly timeOff: Readonly<Record<string, string>>;
  readonly adpCompanyCode: string;
  readonly adpBatchId: string;
  readonly paychexClientId: string;
}

const PROVIDER_DEFAULTS: Readonly<
  Record<ProviderLayout, Pick<PayrollCodes, 'regular' | 'overtime' | 'doubleTime'>>
> = {
  adp_wfn: { regular: 'REG', overtime: 'OT', doubleTime: 'DBL' },
  paychex_flex: { regular: 'Hourly', overtime: 'Overtime', doubleTime: 'Double Time' },
  gusto: { regular: 'regular_hours', overtime: 'overtime_hours', doubleTime: 'double_overtime_hours' },
  qbo_payroll: { regular: 'Hourly', overtime: 'Overtime Hourly', doubleTime: 'Double Overtime Hourly' },
};

/** The default code of a time off type for a provider (Gusto wants a column name, the rest a code). */
function timeOffDefault(layout: ProviderLayout, code: string): string {
  return layout === 'gusto' ? `${code.toLowerCase()}_hours` : code;
}

const MAX_CODE = 40;

/** Trims a typed code, keeps it short and on one line. Blank means "use the default". */
export function cleanCode(value: unknown): string {
  return typeof value === 'string' ? cutText(value.replace(/[\r\n,"]+/g, ' ').trim(), MAX_CODE) : '';
}

/** Reads what is stored (any shape) into saved codes. */
export function readSavedCodes(stored: unknown): SavedPayrollCodes {
  const raw = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const off = raw.timeOff && typeof raw.timeOff === 'object' ? (raw.timeOff as Record<string, unknown>) : {};
  const timeOff: Record<string, string> = {};
  for (const [code, value] of Object.entries(off))
    if (/^[A-Z][A-Z0-9_]{0,11}$/.test(code) && cleanCode(value)) timeOff[code] = cleanCode(value);
  return {
    regular: cleanCode(raw.regular),
    overtime: cleanCode(raw.overtime),
    doubleTime: cleanCode(raw.doubleTime),
    timeOff,
    adpCompanyCode: cleanCode(raw.adpCompanyCode),
    adpBatchId: cleanCode(raw.adpBatchId),
    paychexClientId: cleanCode(raw.paychexClientId),
  };
}

/** The codes for one provider: what the workspace saved, else the provider's usual names. */
export function codesFor(
  layout: ProviderLayout,
  saved: SavedPayrollCodes,
  paidTypes: readonly string[],
): PayrollCodes {
  const base = PROVIDER_DEFAULTS[layout];
  const timeOff: Record<string, string> = {};
  for (const code of paidTypes) timeOff[code] = saved.timeOff?.[code] || timeOffDefault(layout, code);
  return {
    regular: saved.regular || base.regular,
    overtime: saved.overtime || base.overtime,
    doubleTime: saved.doubleTime || base.doubleTime,
    timeOff,
    adpCompanyCode: saved.adpCompanyCode ?? '',
    adpBatchId: saved.adpBatchId || 'CREW',
    paychexClientId: saved.paychexClientId ?? '',
  };
}

/** What stops a provider file before it is made, in plain words (null when nothing does). */
export function missingForProvider(layout: ProviderLayout, codes: PayrollCodes): string | null {
  if (layout === 'adp_wfn' && !codes.adpCompanyCode)
    return 'Type your ADP company code under Earning codes first. ADP will not take the file without it.';
  if (layout === 'paychex_flex' && !codes.paychexClientId)
    return 'Type your Paychex client ID under Earning codes first. Paychex will not take the file without it.';
  return null;
}

export const PROVIDER_COLUMNS: Readonly<Record<Exclude<ProviderLayout, 'gusto'>, readonly string[]>> = {
  adp_wfn: ['Co Code', 'Batch ID', 'File #', 'Reg Hours', 'O/T Hours', 'Hours 3 Code', 'Hours 3 Amount'],
  paychex_flex: ['Client ID', 'Worker ID', 'Last Name', 'First Name', 'Pay Component', 'Hours', 'Line Date'],
  qbo_payroll: ['Employee', 'Date', 'Pay Item', 'Hours'],
};

/** The columns of a provider file in order. Gusto adds one column per paid time off type. */
export function providerColumns(
  layout: ProviderLayout,
  codes: PayrollCodes,
  paidTypes: readonly string[],
): string[] {
  if (layout === 'gusto')
    return [
      'first_name',
      'last_name',
      'employee_id',
      codes.regular,
      codes.overtime,
      codes.doubleTime,
      ...paidTypes.map((code) => codes.timeOff[code] ?? timeOffDefault('gusto', code)),
    ];
  return [...PROVIDER_COLUMNS[layout]];
}

export interface ProviderFileInput {
  readonly layout: ProviderLayout;
  readonly days: readonly HoursDay[];
  readonly people: ReadonlyMap<string, HoursPerson>;
  readonly sites: ReadonlyMap<string, HoursSite>;
  readonly paidTypes?: readonly string[];
  readonly codes: PayrollCodes;
}

const EMPTY: DayHours = { regular: 0, overtime: 0, doubleTime: 0, unpaidBreak: 0, timeOff: {}, total: 0 };

/** Hours that hold only some buckets (one file row), with the total of those buckets. */
function partHours(
  part: Partial<Pick<DayHours, 'regular' | 'overtime' | 'doubleTime'>> & {
    readonly timeOff?: Readonly<Record<string, number>>;
  },
): DayHours {
  const timeOff = part.timeOff ?? {};
  const regular = part.regular ?? 0;
  const overtime = part.overtime ?? 0;
  const doubleTime = part.doubleTime ?? 0;
  return {
    ...EMPTY,
    regular,
    overtime,
    doubleTime,
    timeOff,
    total: regular + overtime + doubleTime + Object.values(timeOff).reduce((sum, value) => sum + value, 0),
  };
}

const weekEndOf = (weekStart: string): string => {
  const [y, m, d] = weekStart.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);
};

interface Group {
  readonly person: HoursPerson;
  readonly site: HoursSite;
  readonly weekStart: string;
  readonly workDate: string | null;
  readonly hours: DayHours;
}

/** Days grouped by person, site and week (or day for QuickBooks), sorted like the generic files. */
function groupsOf(input: ProviderFileInput, byDay: boolean): Group[] {
  const paidTypes = input.paidTypes ?? [];
  const map = new Map<string, HoursDay[]>();
  for (const day of input.days) {
    const key = [day.weekStart, day.siteId, day.personId, byDay ? day.workDate : ''].join('|');
    map.set(key, [...(map.get(key) ?? []), day]);
  }
  const out: Group[] = [];
  for (const list of map.values()) {
    const first = list[0]!;
    const person = input.people.get(first.personId);
    const site = input.sites.get(first.siteId);
    if (!person || !site) continue;
    out.push({
      person,
      site,
      weekStart: first.weekStart,
      workDate: byDay ? first.workDate : null,
      hours: addHours(
        list.map((day) => dayHours(day, paidTypes)),
        paidTypes,
      ),
    });
  }
  return out.sort(
    (a, b) =>
      a.weekStart.localeCompare(b.weekStart) ||
      a.site.code.localeCompare(b.site.code) ||
      a.person.lastName.localeCompare(b.person.lastName) ||
      a.person.firstName.localeCompare(b.person.firstName) ||
      a.person.number.localeCompare(b.person.number) ||
      (a.workDate ?? '').localeCompare(b.workDate ?? ''),
  );
}

/** Each bucket with hours, in file order: regular, overtime, double time, then the paid time off types. */
function buckets(
  hours: DayHours,
  codes: PayrollCodes,
  paidTypes: readonly string[],
): { readonly code: string; readonly hours: DayHours }[] {
  const out: { code: string; hours: DayHours }[] = [];
  if (hours.regular) out.push({ code: codes.regular, hours: partHours({ regular: hours.regular }) });
  if (hours.overtime) out.push({ code: codes.overtime, hours: partHours({ overtime: hours.overtime }) });
  if (hours.doubleTime)
    out.push({ code: codes.doubleTime, hours: partHours({ doubleTime: hours.doubleTime }) });
  for (const type of paidTypes) {
    const value = hours.timeOff[type] ?? 0;
    if (value)
      out.push({ code: codes.timeOff[type] ?? type, hours: partHours({ timeOff: { [type]: value } }) });
  }
  return out;
}

const idOf = (person: HoursPerson) => person.payrollId || person.number;

/** A provider payroll file. Throws nothing: check `missingForProvider` first. */
export function buildProviderFile(input: ProviderFileInput): HoursFile {
  const paidTypes = input.paidTypes ?? [];
  const { codes, layout } = input;
  const columns = providerColumns(layout, codes, paidTypes);
  const rows: HoursFileRow[] = [];
  const push = (group: Group, cells: Record<string, string>, hours: DayHours) =>
    rows.push({
      cells,
      hours,
      personId: group.person.id,
      siteId: group.site.id,
      weekStart: group.weekStart,
      workDate: group.workDate,
    });

  for (const group of groupsOf(input, layout === 'qbo_payroll')) {
    const { person, hours } = group;
    if (layout === 'adp_wfn') {
      const head = { 'Co Code': codes.adpCompanyCode, 'Batch ID': codes.adpBatchId, 'File #': idOf(person) };
      push(
        group,
        {
          ...head,
          'Reg Hours': hours100Text(hours.regular),
          'O/T Hours': hours100Text(hours.overtime),
          'Hours 3 Code': '',
          'Hours 3 Amount': '',
        },
        partHours({ regular: hours.regular, overtime: hours.overtime }),
      );
      for (const extra of buckets(hours, codes, paidTypes).filter(
        (entry) => entry.hours.regular === 0 && entry.hours.overtime === 0,
      )) {
        push(
          group,
          {
            ...head,
            'Reg Hours': '',
            'O/T Hours': '',
            'Hours 3 Code': extra.code,
            'Hours 3 Amount': hours100Text(extra.hours.total),
          },
          extra.hours,
        );
      }
    } else if (layout === 'paychex_flex') {
      for (const entry of buckets(hours, codes, paidTypes)) {
        push(
          group,
          {
            'Client ID': codes.paychexClientId,
            'Worker ID': idOf(person),
            'Last Name': person.lastName,
            'First Name': person.firstName,
            'Pay Component': entry.code,
            Hours: hours100Text(entry.hours.total),
            'Line Date': weekEndOf(group.weekStart),
          },
          entry.hours,
        );
      }
    } else if (layout === 'qbo_payroll') {
      for (const entry of buckets(hours, codes, paidTypes)) {
        push(
          group,
          {
            Employee: `${person.firstName} ${person.lastName}`.trim(),
            Date: group.workDate ?? group.weekStart,
            'Pay Item': entry.code,
            Hours: hours100Text(entry.hours.total),
          },
          entry.hours,
        );
      }
    } else {
      const cells: Record<string, string> = {
        first_name: person.firstName,
        last_name: person.lastName,
        employee_id: idOf(person),
        [codes.regular]: hours100Text(hours.regular),
        [codes.overtime]: hours100Text(hours.overtime),
        [codes.doubleTime]: hours100Text(hours.doubleTime),
      };
      for (const type of paidTypes)
        cells[codes.timeOff[type] ?? timeOffDefault('gusto', type)] = hours100Text(hours.timeOff[type] ?? 0);
      push(
        group,
        cells,
        partHours({
          regular: hours.regular,
          overtime: hours.overtime,
          doubleTime: hours.doubleTime,
          timeOff: hours.timeOff,
        }),
      );
    }
  }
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

/**
 * The time off balance file (docs/crew/SPEC.md 7, `time_off_balances.csv`): columns
 * `employee_number*`, `time_off_code*`, `balance_hours*`, `as_of*`, plus optional `mode` (set or add)
 * and `note`. Reads the file into rows the server checks; the server checks every cell (the date too),
 * so this only finds the columns. Pure module, runs in the browser.
 */
import { parseCsv } from './parse';
import { toCsv } from './write';

export interface BalanceFileRow {
  readonly number: string;
  readonly type: string;
  readonly hours: string;
  readonly asOf: string;
  readonly mode: string | null;
  readonly note: string | null;
}

type Column = 'number' | 'type' | 'hours' | 'asOf' | 'mode' | 'note';

/** Header names each column answers to, the spec name first (it is the one a refusal names). */
export const BALANCE_HEADER_ALIASES: Readonly<Record<Column, readonly string[]>> = {
  number: ['employee_number', 'number', 'employee', 'emp', 'id'],
  type: ['time_off_code', 'type', 'type_code', 'time_off_type', 'kind', 'code'],
  hours: ['balance_hours', 'hours', 'balance'],
  asOf: ['as_of', 'as_of_date', 'asof', 'date', 'effective_date'],
  mode: ['mode', 'action'],
  note: ['note', 'notes', 'comment'],
};

const REQUIRED = ['number', 'type', 'hours', 'asOf'] as const;

const normalizeHeader = (header: string) =>
  header
    .trim()
    .toLowerCase()
    .replace(/^\*+|\*+$/g, '')
    .replace(/[\s-]+/g, '_');

/** Reads a balance file. `missing` names the required columns not found (by their spec names). */
export function readBalanceFile(text: string): {
  readonly rows: BalanceFileRow[];
  readonly missing: string[];
} {
  const parsed = parseCsv(text, { maxRows: 2000 });
  const headers = parsed.headers.map(normalizeHeader);
  const col = (key: Column) => headers.findIndex((header) => BALANCE_HEADER_ALIASES[key].includes(header));
  const at: Record<Column, number> = {
    number: col('number'),
    type: col('type'),
    hours: col('hours'),
    asOf: col('asOf'),
    mode: col('mode'),
    note: col('note'),
  };
  const missing = REQUIRED.filter((key) => at[key] < 0).map((key) => BALANCE_HEADER_ALIASES[key][0]!);
  if (missing.length > 0) return { rows: [], missing };
  const cell = (row: readonly string[], key: Column) => (at[key] >= 0 ? (row[at[key]] ?? '').trim() : '');
  const rows = parsed.rows
    .filter((row) => row.some((value) => value.trim() !== ''))
    .map((row) => ({
      number: cell(row, 'number'),
      type: cell(row, 'type'),
      hours: cell(row, 'hours'),
      asOf: cell(row, 'asOf'),
      mode: at.mode >= 0 ? cell(row, 'mode') : null,
      note: cell(row, 'note') || null,
    }));
  return { rows, missing };
}

/** The template people download: the spec columns, then the optional ones. */
export const BALANCE_TEMPLATE = toCsv(
  ['employee_number', 'time_off_code', 'balance_hours', 'as_of', 'mode', 'note'],
  [
    ['1001', 'PTO', '40', '2026-01-01', 'set', 'Start of year'],
    ['1001', 'SICK', '24', '2026-01-01', 'set', ''],
    ['1002', 'PTO', '8', '2026-01-01', 'add', 'Carried over'],
  ],
);

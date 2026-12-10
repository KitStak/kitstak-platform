/**
 * The Plan inputs stream (docs/crew/SPEC.md section 7):
 *   plan_inputs.csv  entry_id, work_date*, site_code, label*, activity, units*, units_per_labor_hour, setup_hours
 *                    row match entry_id, else (work_date, site_code, label)
 * Its columns, help, examples and the pure reader of one row. The server resolves the site (a blank site code
 * is the default site) and the row it matches. A blank pace means "use the target pace on file".
 */
import { PLAN_ACTIVITIES, readDecimal, type PlanActivity } from '../plan';
import { cleanCell, parseChoice, parseCode, parseDate, parseText, type Coerced } from './coerce';
import type { StreamColumn, StreamIssue } from './skill-files';

const col = (
  key: string,
  label: string,
  help: string,
  examples: readonly [string, string],
  required: boolean,
  aliases: readonly string[],
): StreamColumn => ({ key, label, help, examples, required, aliases });

export const PLAN_INPUT_COLUMNS: readonly StreamColumn[] = [
  col(
    'entry_id',
    'Entry id',
    'Leave empty for new work. A file from Export has it, so changed rows match.',
    ['', ''],
    false,
    ['id', 'plan id', 'row id'],
  ),
  col(
    'work_date',
    'Work date',
    'The day the work is done, like 2026-12-08.',
    ['2026-12-08', '2026-12-09'],
    true,
    ['date', 'day', 'build date', 'due date'],
  ),
  col(
    'site_code',
    'Site code',
    'The site code from Settings, like MLT1. Empty means the default site.',
    ['MLT1', 'KS2'],
    false,
    ['site', 'warehouse', 'location'],
  ),
  col(
    'label',
    'Work',
    'What the work is, like "Kit A100 holiday sets".',
    ['Kit A100 holiday sets', 'Acme inbound trailer'],
    true,
    ['name', 'job', 'description', 'work'],
  ),
  col(
    'activity',
    'Kind of work',
    'kit_build, receiving, pick_pack or other. The words work too.',
    ['kit_build', 'receiving'],
    false,
    ['type', 'kind', 'activity type'],
  ),
  col('units', 'How many', 'The number of kits, cartons or lines.', ['1200', '2400'], true, [
    'quantity',
    'qty',
    'count',
    'units planned',
  ]),
  col(
    'units_per_labor_hour',
    'Target pace',
    'How many one person does in an hour. Empty uses the pace on file.',
    ['16', ''],
    false,
    ['pace', 'rate', 'uph', 'units per hour'],
  ),
  col('setup_hours', 'Setup hours', 'Changeover or line setup hours.', ['4', '0'], false, [
    'setup',
    'changeover',
  ]),
];

export interface PlanInputRowValues {
  readonly entry_id?: string;
  readonly work_date?: string;
  readonly site_code?: string;
  readonly label?: string;
  readonly activity?: PlanActivity;
  readonly units?: string;
  readonly units_per_labor_hour?: string;
  readonly setup_hours?: string;
}

const decimal =
  (places: number, options: { readonly min?: number; readonly above?: number }) =>
  (text: string): Coerced<string> => {
    const read = readDecimal(text, { places, ...options });
    return read.ok ? { ok: true, value: read.value } : { ok: false, message: read.message };
  };

const READERS: Readonly<Record<string, (text: string) => Coerced<unknown>>> = {
  entry_id: (text) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
      ? { ok: true, value: text.toLowerCase() }
      : { ok: false, message: 'That is not an entry id from Crew. Leave it empty for new work.' },
  work_date: (text) => parseDate(text),
  site_code: (text) => parseCode(text, 40),
  label: (text) => parseText(text.replace(/\s+/g, ' ').trim(), 120),
  activity: (text) =>
    parseChoice(text, PLAN_ACTIVITIES, {
      kit: 'kit_build',
      kits: 'kit_build',
      kitting: 'kit_build',
      build: 'kit_build',
      builds: 'kit_build',
      kit_builds: 'kit_build',
      receive: 'receiving',
      inbound: 'receiving',
      pick: 'pick_pack',
      picking: 'pick_pack',
      pick_and_pack: 'pick_pack',
      packing: 'pick_pack',
      orders: 'pick_pack',
    }),
  units: decimal(3, { min: 0 }),
  units_per_labor_hour: decimal(3, { above: 0 }),
  setup_hours: decimal(2, { min: 0 }),
};

/** Reads one plan inputs row. Never throws. */
export function readPlanInputRow(cells: Readonly<Record<string, string | undefined>>): {
  readonly values: PlanInputRowValues;
  readonly issues: StreamIssue[];
} {
  const values: Record<string, unknown> = {};
  const issues: StreamIssue[] = [];
  for (const column of PLAN_INPUT_COLUMNS) {
    const text = cleanCell(cells[column.key]);
    if (text === '') {
      if (column.required)
        issues.push({ column: column.key, level: 'error', message: `${column.label} is needed.` });
      continue;
    }
    const got = READERS[column.key]!(text);
    if (got.ok) values[column.key] = got.value;
    else issues.push({ column: column.key, level: 'error', message: got.message });
  }
  return { values: values as PlanInputRowValues, issues };
}

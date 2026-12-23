/**
 * The pure parts of "Export everything" (T-26, LIFE-04): how one database value becomes a CSV
 * cell, the column a reference gets beside its id, the name of the ZIP and the text of README.txt.
 * The reads and the access check live in `src/server/domain/export-everything.ts`.
 */
import { EXPORT_ERROR_LINES, failedFileText } from '@kitstak/export-archive/readme';
import { rawCell, type CsvCell } from './csv/write';

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const CRLF = String.fromCharCode(13, 10);

/**
 * One stored value as a CSV cell. Dates are written as ISO 8601 in UTC, lists as their items
 * joined with "; ", and structured values as JSON. A numeric column (`numeric: true`) is written
 * as a number, so a negative amount is not taken for a formula; every other text keeps the
 * formula guard of the CSV writer.
 */
export function exportCell(value: unknown, numeric = false): CsvCell {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : rawCell(value.toISOString());
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value;
  if (typeof value === 'string') return numeric && PLAIN_NUMBER.test(value) ? rawCell(value) : value;
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string' || typeof item === 'number')
      ? value.join('; ')
      : JSON.stringify(value);
  }
  return JSON.stringify(value);
}

/**
 * The header of the readable column that sits beside a reference: `person_id` with `number`
 * gives `person_number`, `approved_by` with `name` gives `approved_by_name`.
 */
export function labelHeader(idHeader: string, suffix: string): string {
  return `${idHeader.replace(/_id$/, '')}_${suffix}`;
}

/** `crew-<workspace>-<day>.zip`. */
export function everythingFileName(orgSlug: string, day: string): string {
  const slug = orgSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `crew-${slug || 'workspace'}-${day}.zip`;
}

export interface ReadmeFile {
  readonly name: string;
  readonly about: string;
  readonly rows: number;
  /**
   * `cut`: the time or size limit was reached inside this file. `skipped`: it was reached before
   * this file. `failed`: reading it stopped with an error, so rows are missing. Default `complete`.
   */
  readonly state?: 'complete' | 'cut' | 'skipped' | 'failed';
}

export interface ReadmeInput {
  readonly orgName: string;
  readonly madeAt: Date;
  readonly files: readonly ReadmeFile[];
  /** Files and columns this reader may not see, one plain sentence each. */
  readonly leftOut: readonly string[];
}

/** README.txt: what is in the ZIP, whether it is complete, how to read it and what is never in it. */
export function buildReadme(input: ReadmeInput): string {
  const width = Math.max(...input.files.map((file) => file.name.length), 0);
  const rows = (n: number): string => `${n} ${n === 1 ? 'row' : 'rows'}`;
  const failed = input.files.some((file) => file.state === 'failed');
  const limited = input.files.some((file) => file.state === 'cut' || file.state === 'skipped');
  const lines = [
    'KitStak Crew: export of everything',
    `Workspace: ${input.orgName}`,
    `Made: ${input.madeAt.toISOString()} (UTC)`,
    '',
    ...(failed || limited ? ['THIS EXPORT IS NOT COMPLETE.'] : []),
    ...(failed ? EXPORT_ERROR_LINES : []),
    ...(limited
      ? [
          'One download holds at most 3.5 GB and reads for at most 4 minutes. This workspace is larger',
          'than that, so the files listed below as "CUT SHORT" or "NOT EXPORTED" are missing rows.',
          'Ask KitStak support for a full export of the missing files.',
        ]
      : []),
    failed || limited
      ? 'Every other file is complete.'
      : 'This export is complete: every file holds all of its rows.',
    '',
    'Files',
    ...input.files.map((file) => {
      const state =
        file.state === 'cut'
          ? `CUT SHORT after ${rows(file.rows)}`
          : file.state === 'skipped'
            ? 'NOT EXPORTED'
            : file.state === 'failed'
              ? failedFileText(file.rows)
              : rows(file.rows);
      return `  ${file.name.padEnd(width)}  ${state}. ${file.about}`;
    }),
    '',
    'How to read the files',
    '  Each file is CSV in UTF-8 with a byte order mark, so it opens in Excel.',
    '  Rows link to each other by id: person_id in one file is id in people.csv, and so on.',
    '  Beside most ids there is a readable column, such as person_number or site_code.',
    '  Times are in UTC, like 2026-12-02T14:30:00.000Z. Days are like 2026-12-02.',
    '  Durations are whole minutes and money is whole cents.',
    '  A text that starts with =, +, - or @ has an apostrophe in front, so a spreadsheet does not run it.',
    '',
    'Not in this export',
    '  PINs, badges, time clock keys and agency link keys: Crew keeps only hashes of them.',
    '  The files themselves (card copies, punch photos, payroll files). attachments.csv lists them.',
    '  Deleted records. A row that points at one keeps its id.',
    '  The details of each change in the activity log. activity.csv says who did what and when.',
    '  Notices, email queues, import working rows and sync state, which Crew rebuilds as it runs.',
    ...input.leftOut.map((line) => `  ${line}`),
  ];
  return `${lines.join(CRLF)}${CRLF}`;
}

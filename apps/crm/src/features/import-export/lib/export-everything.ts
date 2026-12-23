/**
 * Pure parts of "Export everything" (T-26, LIFE-04): file names inside the ZIP, CSV file bytes and
 * the README. The CSV writer is the board export's (`./csv`), so cells that a spreadsheet would run
 * as a formula are neutralised the same way. The ZIP is written as a stream by
 * `@kitstak/export-archive` in the service (F-138).
 */
import { EXPORT_ERROR_LINES, failedFileText } from '@kitstak/export-archive/readme';
import { toCsv, UTF8_BOM, type CsvCell } from './csv';

export interface EverythingFile {
  readonly name: string;
  readonly data: Uint8Array;
  /** Data rows (the header is not counted). Zero for README.txt. */
  readonly rows: number;
  /** One line for README.txt. */
  readonly about: string;
}

const encoder = new TextEncoder();

/** A CSV file of the ZIP: UTF-8 with a BOM, CRLF line ends, a header row first. */
export function csvFile(
  name: string,
  about: string,
  header: readonly string[],
  rows: readonly (readonly CsvCell[])[],
): EverythingFile {
  return {
    name,
    about,
    rows: rows.length,
    data: encoder.encode(UTF8_BOM + toCsv([header, ...rows]) + '\r\n'),
  };
}

/** The start of a CSV file written in pieces: the byte order mark and the header row. */
export function csvHead(header: readonly string[]): string {
  return `${UTF8_BOM}${toCsv([header])}\r\n`;
}

/** The next rows of a CSV file written in pieces. `csvHead` and then these read as `csvFile` does. */
export function csvRows(rows: readonly (readonly CsvCell[])[]): string {
  return rows.length === 0 ? '' : `${toCsv(rows)}\r\n`;
}

/** A board name as a file name part: no path separators, control characters or reserved characters. */
export function safeNamePart(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .split(/\s+/)
      // A part made of dots only ("..") is a path step, not a name.
      .filter((part) => part !== '' && !/^\.+$/.test(part))
      .join(' ')
      .slice(0, 80)
      .trim() || 'Board'
  );
}

export interface BoardFileNames {
  readonly items: string;
  readonly subitems: string;
}

/** File names of a board's CSVs. The running number keeps two boards of one name apart. */
export function boardFileNames(index: number, boardName: string): BoardFileNames {
  const stem = `boards/${String(index + 1).padStart(3, '0')} ${safeNamePart(boardName)}`;
  return { items: `${stem}.csv`, subitems: `${stem} (subitems).csv` };
}

export function exportZipName(now: Date = new Date()): string {
  return `kitstak-crm-export-${now.toISOString().slice(0, 10)}.zip`;
}

/** ISO date and time in UTC, or an empty cell. */
export function isoCell(value: Date | string | null | undefined): string {
  if (!value) return '';
  return typeof value === 'string' ? value : value.toISOString();
}

/** Money held in cents as a plain decimal number, exact for any size. */
export function centsText(cents: bigint): string {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const rest = String(abs % BigInt(100)).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${rest}`;
}

/** How the reading of a file went. */
export type ReadState = 'complete' | 'cut' | 'failed';

/** One file as README.txt lists it. */
export interface ReadmeFile {
  readonly name: string;
  readonly about: string;
  readonly rows: number;
  /**
   * `cut`: the time or size limit was reached while this file was written, so rows are missing.
   * `skipped`: it was reached before this file. `failed`: rows are missing because reading this
   * file, or one it depends on, stopped with an error. Default `complete`.
   */
  readonly state?: ReadState | 'skipped';
}

export function readmeText(input: {
  readonly orgName: string;
  readonly exportedAt: Date;
  readonly files: readonly ReadmeFile[];
}): string {
  const boardFiles = input.files.filter((file) => file.name.startsWith('boards/'));
  const others = input.files.filter((file) => !file.name.startsWith('boards/'));
  const failed = input.files.some((file) => file.state === 'failed');
  const limited = input.files.some((file) => file.state === 'cut' || file.state === 'skipped');
  const state = (file: ReadmeFile): string =>
    file.state === 'cut'
      ? `CUT SHORT after ${file.rows} rows`
      : file.state === 'skipped'
        ? 'NOT EXPORTED'
        : file.state === 'failed'
          ? failedFileText(file.rows)
          : `${file.rows} rows`;
  const lines = [
    'KitStak CRM: export of everything',
    '',
    `Organization: ${input.orgName}`,
    `Exported at: ${input.exportedAt.toISOString()} (UTC)`,
    '',
    ...(failed || limited ? ['THIS EXPORT IS NOT COMPLETE.'] : []),
    ...(failed ? EXPORT_ERROR_LINES : []),
    ...(limited
      ? [
          'One download holds at most 3.5 GB and reads for at most 4 minutes. This organization is',
          'larger than that, so the files listed below as "CUT SHORT" or "NOT EXPORTED" are missing',
          'rows. Export the missing boards one by one from each board, or ask KitStak support for a',
          'full export.',
        ]
      : []),
    failed || limited
      ? 'Every other file is complete.'
      : 'This export is complete: every file holds all of its rows.',
    '',
    'Every file is CSV: UTF-8 with a byte order mark, comma separated, one header row.',
    'Dates and times are ISO 8601 in UTC. Text that a spreadsheet would run as a formula',
    "starts with an apostrophe (').",
    '',
    'Files',
    ...others.map((file) => `  ${file.name}: ${file.about} (${state(file)})`),
    `  boards/: one file per board, ${boardFiles.length} files. boards.csv lists them.`,
    '    Each board file holds the items of the board with every column of the board.',
    '    A file that ends in "(subitems).csv" holds the subitems of that board.',
    ...boardFiles
      .filter((file) => (file.state ?? 'complete') !== 'complete')
      .map((file) => `    ${file.name}: ${state(file)}`),
    '',
    'Included',
    '  Archived boards, groups and items. The "Archived" column says which.',
    '  Private and shareable boards. Only an owner or an admin can make this export,',
    '  and they can open every board.',
    '',
    'Not included',
    '  Anything in the trash (deleted boards, groups, items, updates and files).',
    '  The content of uploaded files. files.csv lists their names, sizes and where they',
    '  are attached. Download the files you need from their items.',
    '  Activity history, notifications, saved views, favorites and automation run logs.',
    '  The audit log. It has its own export in Admin, Audit log.',
    '  Passwords, sessions, API tokens, webhook addresses and keys.',
    '',
  ];
  return lines.join('\r\n');
}

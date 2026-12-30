/**
 * "Export everything" (T-26, LIFE-04): every business record of one warehouse as CSV files in
 * one ZIP, so a customer can take their data out before the WMS leaves their plan and while it
 * is view only.
 *
 * `db` is the request's warehouse handle (the tenant handle of the session's org), so every
 * statement reads that org's schema and no other. Tables come from the fixed list in
 * `./tables.ts`. Each table is read in pages by primary key (keyset paging) and written to the
 * archive page by page: memory use does not grow with the size of the warehouse.
 */
import { asc, gt, sql, type SQL } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { companySettings } from '@/server/db/schema';
import { EXPORT_TABLES, exportColumnsOf, type ExportTable } from './tables';
import { EXPORT_ERROR_LINES, exportEnding, failedFileText } from '@kitstak/export-archive/readme';
import { ZipStream, type ZipSink } from '@kitstak/export-archive/zip-stream';

/** Rows read per statement. */
export const EXPORT_PAGE_ROWS = 2000;
/** Plain ZIP holds 4 GB per file and per archive: stop well before, for one file and for the whole. */
export const EXPORT_MAX_BYTES = 3_500_000_000;
/** The route may run for 300 seconds: stop reading at 240 so the archive always closes properly. */
export const EXPORT_MAX_MS = 240_000;

const encoder = new TextEncoder();
const BOM = '\uFEFF';

/** A key inside a JSON column that holds a secret (for example the mail password in company defaults). */
const SECRET_KEY = /secret|token|password|credential|api_?key|sealed|_enc$/i;
/** A value sealed by the integration vault (`encryptCredentials`): never exported, wherever it sits. */
const SEALED_VALUE = /^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/;

/**
 * Removes secrets from a value before it is written: sealed values become empty, and keys that
 * name a secret are dropped from JSON at any depth. Everything else is returned unchanged.
 */
export function withoutSecrets(value: unknown): unknown {
  if (typeof value === 'string') return SEALED_VALUE.test(value) ? '' : value;
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(withoutSecrets);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SECRET_KEY.test(key))
      .map(([key, inner]) => [key, withoutSecrets(inner)]),
  );
}

/** One CSV cell.
 Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (typeof value === 'string') text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  else if (value instanceof Date) text = value.toISOString();
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value as number | boolean | bigint);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(cells: readonly unknown[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

export interface ExportedFile {
  readonly file: string;
  readonly about: string;
  readonly rows: number;
  /**
   * `cut`: the limit was reached inside this file. `skipped`: it was reached before this file.
   * `failed`: reading it stopped with an error, so rows are missing.
   */
  readonly state: 'complete' | 'cut' | 'skipped' | 'failed';
}

export interface ExportSummary {
  readonly files: readonly ExportedFile[];
  readonly complete: boolean;
  readonly bytes: number;
}

export interface ExportEverythingOptions {
  /** Who asked, for README.txt. */
  readonly madeBy: string;
  readonly now?: Date;
  readonly pageRows?: number;
  readonly maxMs?: number;
  readonly maxBytes?: number;
  /** The table list; tests pass a short one. */
  readonly tables?: readonly ExportTable[];
  /** Told of each file that could not be read; the archive goes on without its missing rows. */
  readonly onFileError?: (file: string, error: unknown) => void;
}

/** `kitstak-wms-export-2026-12-23.zip` */
export function everythingFileName(now: Date = new Date()): string {
  return `kitstak-wms-export-${now.toISOString().slice(0, 10)}.zip`;
}

/** Rows after `cursor` in primary key order. Values are bound parameters. */
async function readPage(
  db: AppDb,
  entry: ReturnType<typeof exportColumnsOf> & { readonly table: ExportTable['table'] },
  cursor: readonly unknown[] | null,
  limit: number,
): Promise<Record<string, unknown>[]> {
  const keyColumns = entry.key.map((name) => entry.columns[name]!);
  let where: SQL | undefined;
  if (cursor) {
    where =
      keyColumns.length === 1
        ? gt(keyColumns[0]!, cursor[0])
        : sql`(${sql.join(keyColumns, sql`, `)}) > (${sql.join(
            cursor.map((value) => sql`${value}`),
            sql`, `,
          )})`;
  }
  return (await db
    .select(entry.columns)
    .from(entry.table)
    .where(where)
    .orderBy(...keyColumns.map((column) => asc(column)))
    .limit(limit)) as Record<string, unknown>[];
}

const two = (n: number): string => String(n).padStart(2, '0');
const stamp = (at: Date): string =>
  `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`;

/** README.txt: what is in the archive, what is not, and whether it is complete. */
export function readmeText(input: {
  readonly company: string | null;
  readonly madeBy: string;
  readonly at: Date;
  readonly files: readonly ExportedFile[];
}): string {
  const rows = (n: number): string => `${n} ${n === 1 ? 'row' : 'rows'}`;
  const unfinished = input.files.filter((f) => f.state !== 'complete');
  const lines = [
    'KitStak WMS: export of everything',
    '',
    ...(input.company ? [`Company: ${input.company}`] : []),
    `Made: ${stamp(input.at)}`,
    `Made by: ${input.madeBy}`,
    '',
  ];
  if (unfinished.length > 0) lines.push('THIS EXPORT IS NOT COMPLETE.');
  if (unfinished.some((f) => f.state === 'failed')) lines.push(...EXPORT_ERROR_LINES);
  if (unfinished.some((f) => f.state !== 'failed')) {
    lines.push(
      'One download holds at most 3.5 GB and reads for at most 4 minutes. This warehouse is larger',
      'than that, so the files listed below as "cut short" or "not exported" are missing rows.',
      'Ask KitStak support for a full export of the missing files.',
    );
  }
  lines.push(
    unfinished.length > 0
      ? 'Every other file is complete.'
      : 'This export is complete: every file holds all of its rows.',
    '',
  );
  lines.push('Files');
  for (const f of input.files) {
    const state =
      f.state === 'complete'
        ? rows(f.rows)
        : f.state === 'cut'
          ? `CUT SHORT after ${rows(f.rows)}`
          : f.state === 'failed'
            ? failedFileText(f.rows)
            : 'NOT EXPORTED';
    lines.push(`  ${f.file} · ${f.about} · ${state}`);
  }
  lines.push(
    '',
    'How to read the files',
    '  Each file is CSV in UTF-8, with the column names in the first line.',
    '  Records point at each other by id: order_lines.order_id is orders.id, and so on.',
    '  Dates and times are UTC. Amounts in columns ending in _cents are whole cents.',
    "  Text that starts with =, +, @ or a minus sign has an apostrophe (') in front, so a",
    '  spreadsheet shows it as text and does not run it as a formula.',
    '  Rows are read table by table while the warehouse stays in use, so records changed',
    '  during the download can differ by a few moments between files.',
    '',
    'Not included',
    '  Passwords and sign-in data.',
    '  Connection settings and credentials of sales channels and carriers, saved carrier accounts. An account number typed on an order stays with the order.',
    '  Printer connections.',
    '  Logs: the change log, the security log, integration and carrier logs, workflow run history.',
    '  Personal screen preferences, saved views and notifications.',
    '  The contents of uploaded files. files.csv lists their names, types, sizes and owners.',
    '',
  );
  return lines.join('\r\n');
}

/**
 * Writes the whole archive to `sink`. Reading stops at the time or size limit; README.txt, the
 * last entry, says which files are complete, so a limit is never silent. A table that cannot be
 * read is closed where it stands and named there too, and the other tables are still written.
 */
export async function writeEverything(
  db: AppDb,
  sink: ZipSink,
  options: ExportEverythingOptions,
): Promise<ExportSummary> {
  const now = options.now ?? new Date();
  const pageRows = options.pageRows ?? EXPORT_PAGE_ROWS;
  const maxBytes = options.maxBytes ?? EXPORT_MAX_BYTES;
  const deadline = Date.now() + (options.maxMs ?? EXPORT_MAX_MS);
  const zip = new ZipStream(sink, now);
  const files: ExportedFile[] = [];
  let exhausted = false;

  for (const table of options.tables ?? EXPORT_TABLES) {
    if (exhausted) {
      files.push({ file: table.file, about: table.about, rows: 0, state: 'skipped' });
      continue;
    }
    const entry = { ...exportColumnsOf(table), table: table.table };
    const names = Object.keys(entry.columns);
    let rows = 0;
    let cut = false;
    const failure = await zip.tryFile(table.file, async (push) => {
      let fileBytes = 0;
      const write = async (text: string): Promise<void> => {
        const bytes = encoder.encode(text);
        fileBytes += bytes.length;
        await push(bytes);
      };
      await write(BOM + csvLine(names));
      let cursor: readonly unknown[] | null = null;
      for (;;) {
        const page = await readPage(db, entry, cursor, pageRows);
        if (page.length === 0) break;
        let text = '';
        for (const row of page) text += csvLine(names.map((name) => withoutSecrets(row[name])));
        await write(text);
        rows += page.length;
        if (page.length < pageRows) break;
        const last = page[page.length - 1]!;
        cursor = entry.key.map((name) => last[name]);
        if (Date.now() > deadline || fileBytes > maxBytes || zip.bytesWritten > maxBytes) {
          cut = true;
          break;
        }
      }
    });
    if (failure) options.onFileError?.(table.file, failure.error);
    files.push({
      file: table.file,
      about: table.about,
      rows,
      state: failure ? 'failed' : cut ? 'cut' : 'complete',
    });
    if (cut || Date.now() > deadline || zip.bytesWritten > maxBytes) exhausted = true;
  }

  // Only a line of README.txt: a name that cannot be read is left out, not a reason to stop.
  const [company] = await db
    .select({ name: companySettings.displayName })
    .from(companySettings)
    .limit(1)
    .catch((error: unknown) => {
      options.onFileError?.('README.txt', error);
      return [];
    });
  const complete = files.every((f) => f.state === 'complete');
  await zip.text(
    'README.txt',
    readmeText({ company: company?.name ?? null, madeBy: options.madeBy, at: now, files }),
  );
  await zip.end(exportEnding(files));
  return { files, complete, bytes: zip.bytesWritten };
}

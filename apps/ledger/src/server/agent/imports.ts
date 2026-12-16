/**
 * The setup imports for a platform API token: the import center's own check and commit, kept to imports
 * a token opened. A token cannot bring in or throw away a file that a person put in, even when that
 * person owns the token. A token's import only adds.
 */
import 'server-only';
import { z } from 'zod';
import { toCsv } from '@/lib/csv/write';
import type { DomainContext } from '@/server/domain/_shared';
import {
  checkSetupImport,
  commitSetupImport,
  discardSetupImport,
  getImportBatch,
  readImportFile,
  type ImportBatchView,
} from '@/server/domain/setup-import';
import { forbidden, invalid, notFound } from '@/server/errors';
import { readChoiceList } from '@/server/csv/cells';
import { isSetupStream, KIND_ALIASES, SETUP_STREAMS, STREAMS, type SetupStream } from '@/server/csv/streams';
import { VENDOR_KINDS } from '@/lib/vendor-kinds';
import { operation } from '@/server/operations/_operation';
import { NO_LINKS, NO_TEMP_AGENCY } from './words';

/** How an import that a token opened is told apart. People see it as the file name. */
const MARK = 'API token: ';
export const ADDS_ONLY =
  'An API token can only import new records. Some rows here would change what is there: leave them out, or change those records one by one.';
/** The check and the commit write row by row, and a file this long takes the database minutes. */
export const IMPORT_TIMEOUT_SECONDS = 240;
/** Each new record is several statements, and the endpoint takes 1 MB. */
const MAX_ROWS = 1000;

const batchId = z.uuid();
const stream = z.enum(SETUP_STREAMS);

async function ownBatch(ctx: DomainContext, wanted: string) {
  const found = await getImportBatch(ctx, wanted);
  if (
    !isSetupStream(found.batch.stream) ||
    found.batch.createdBy !== ctx.userId ||
    !found.batch.fileName?.startsWith(MARK)
  )
    throw notFound('That import');
  return found;
}

function shown(batch: ImportBatchView) {
  const { createdBy: _by, createdByName: _name, ...rest } = batch;
  void _by;
  void _name;
  return rest;
}

/* ---------------------------------------------------------------- reads */

/** The columns of one kind of file, for the header row. */
export const importTemplate = operation(z.object({ stream }), async (data) => {
  const def = STREAMS[data.stream];
  return {
    stream: data.stream,
    match: def.match,
    columns: def.columns.map(({ key, label, required }) => ({ key, label, required: required ?? false })),
  };
});

export const importGet = operation(z.object({ batchId }), async (data, ctx) =>
  shown((await ownBatch(ctx, data.batchId)).batch),
);

export const importRows = operation(
  z.object({
    batchId,
    action: z.enum(['create', 'update', 'unchanged', 'error', 'skip', 'problems', 'all']).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  async (data, ctx) => {
    const wanted = data.action ?? 'problems';
    const { rows } = await ownBatch(ctx, data.batchId);
    const found = rows.filter(
      (row) =>
        wanted === 'all' ||
        (wanted === 'problems'
          ? row.action !== 'create' && row.action !== 'unchanged'
          : row.action === wanted),
    );
    const offset = data.offset ?? 0;
    return { total: found.length, rows: found.slice(offset, offset + (data.limit ?? 50)) };
  },
);

/* ---------------------------------------------------------------- writes */

/** What a token may not set is refused in a file too, and nothing is dropped. */
function assertFile(kind: SetupStream, csv: string): void {
  const { rows, headers } = readImportFile(kind, csv);
  // A header that matches no column would be left out without a word.
  const lost = headers.filter((use) => use.column === null).map((use) => use.header);
  if (lost.length > 0)
    throw invalid(
      `Ledger does not know ${lost.map((header) => `"${header}"`).join(', ')}. Rename it to a column of the file, or name it in leaveOut.`,
      { headers: 'Not all of them are known.' },
    );
  // Two customers of one name pass the check and then stop the save, so the file is refused here, by row.
  if (kind === 'customers') {
    const seen = new Map<string, number>();
    for (const row of rows) {
      const name = (row.cells.name ?? '').trim().toLowerCase();
      const first = seen.get(name);
      if (name && first !== undefined)
        throw invalid(
          `Rows ${first} and ${row.rowNumber} are both named ${row.cells.name?.trim()}. Give each customer one row.`,
          { rows: 'Two rows of one name.' },
        );
      if (name) seen.set(name, row.rowNumber);
    }
  }
  // Read the way the import reads it, so a word like "staffing" is seen for what it is.
  const agency = (cell: string | undefined): boolean => {
    const read = readChoiceList(cell ?? '', VENDOR_KINDS, KIND_ALIASES);
    return read.ok && read.value.includes('temp_agency');
  };
  if (
    kind === 'vendors' &&
    rows.some((row) => /temp/i.test(row.cells.kinds ?? '') || agency(row.cells.kinds))
  )
    throw forbidden(NO_TEMP_AGENCY);
  if (kind === 'accounts' && rows.some((row) => (row.cells.pulse_cost_category ?? '').trim() !== ''))
    throw forbidden(NO_LINKS);
}

/** Puts a file on the import page and checks every row. Saves no record. */
export const importCheck = operation(
  z.object({
    stream,
    name: z.string().trim().min(1).max(150).optional(),
    headers: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
    // The import reads 2,000 characters of a cell and cuts the rest, so a longer one is refused here.
    rows: z
      .array(z.array(z.string().max(2000)).max(100))
      .min(1)
      .max(MAX_ROWS),
    /** Headers to leave out on purpose. */
    leaveOut: z.array(z.string().trim().max(200)).max(100).optional(),
  }),
  async (data, ctx) => {
    const bad = data.rows.findIndex(
      (row) => row.length > data.headers.length || row.every((cell) => cell.trim() === ''),
    );
    if (bad >= 0)
      throw invalid(
        `Row ${bad + 2} (the header is row 1) is empty or has more cells than there are headers.`,
        { rows: 'A row does not fit the headers.' },
      );
    // A header left out goes with its cells, whatever column it would have fed.
    const leaveOut = new Set(data.leaveOut ?? []);
    const keep = data.headers.flatMap((header, index) => (leaveOut.has(header) ? [] : [index]));
    if (keep.length === 0) throw invalid('Every header is left out.');
    const csv = toCsv(
      keep.map((index) => data.headers[index]!),
      data.rows.map((row) => keep.map((index) => row[index] ?? '')),
    );
    assertFile(data.stream, csv);
    const { batchId: made } = await checkSetupImport(ctx, {
      stream: data.stream,
      fileName: `${MARK}${data.name ?? data.stream}`,
      text: csv,
    });
    return importGet.run({ batchId: made }, ctx);
  },
);

export const importCommit = operation(
  z.object({ batchId, skipBadRows: z.boolean().optional() }),
  async (data, ctx) => {
    await ownBatch(ctx, data.batchId);
    const counts = await commitSetupImport(ctx, data.batchId, { skipBadRows: data.skipBadRows ?? false });
    // Counted while bringing them in, so it is what really happened. Throwing undoes it.
    if (counts.update > 0) throw forbidden(ADDS_ONLY);
    return counts;
  },
);

/** Throws away a file that was never brought in, so it does not stay on the import page. */
export const importDiscard = operation(z.object({ batchId }), async (data, ctx) => {
  await ownBatch(ctx, data.batchId);
  await discardSetupImport(ctx, data.batchId);
  return { discarded: true };
});

/**
 * The People import for a platform API token: the import center's own steps (open, add rows, check,
 * bring in, undo), kept to imports a token opened. A token cannot bring in, undo or throw away a file
 * that a person put in, even when that person owns the token. A token's import only adds people.
 */
import 'server-only';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import {
  addImportRows,
  checkImport,
  commitImport,
  createImportBatch,
  discardImport,
  getImportBatch,
  MAX_CHUNK_ROWS,
  undoImport,
} from '@/server/domain/imports';
import { forbidden, invalid, notFound } from '@/server/errors';
import { PEOPLE_COLUMNS, type PeopleColumnKey } from '@/lib/csv/people';
import { operation } from '@/server/operations/_operation';
import { importColumns, importHeaders, importOptions } from '@/server/operations/imports';

/** How an import that a token opened is told apart. People see it as the file name. */
const MARK = 'API token: ';

/** Pay and private columns, and the badge, which is how someone clocks in. */
const REFUSED_COLUMNS: ReadonlySet<string> = new Set<PeopleColumnKey>([
  ...PEOPLE_COLUMNS.filter((column) => column.right !== 'any').map((column) => column.key),
  'badge',
]);
export const COLUMNS_REFUSED =
  'An API token cannot import pay, email, phone, emergency contacts or badges. Set those columns to null.';
export const ADDS_ONLY =
  'An API token can only import new people. Some rows here are people who are there already: leave them out, or change those people one by one.';
export const NO_AGENCIES = 'An API token cannot make agencies through a file. Add the agency first.';

/** Each new person is a dozen statements, so a longer file would not be done before the request is stopped. */
export const MAX_TOKEN_ROWS = 1000;

const batchId = z.string().uuid();
const batchOnly = z.object({ batchId });
const options = importOptions.omit({ makeAgencies: true });
/** A large file takes the database minutes, not seconds. The route allows 300. */
export const IMPORT_TIMEOUT_SECONDS = 240;

async function ownBatch(ctx: DomainContext, wanted: string) {
  const found = await getImportBatch(ctx, wanted);
  if (found.batch.createdBy !== ctx.userId || !found.batch.fileName?.startsWith(MARK))
    throw notFound('That import');
  // The mark is only a file name, so what a token may not import is asked at every step.
  if (found.columns.some((column) => column !== null && REFUSED_COLUMNS.has(column)))
    throw forbidden(COLUMNS_REFUSED);
  return found;
}

/**
 * People who are there already, changed by the file or not. Which of the two, and which fields differ,
 * would let a file be used to guess existing field values, so a token is not told.
 */
const THERE: ReadonlySet<string | null> = new Set(['update', 'unchanged']);
const countsFor = <T extends { readonly update: number; readonly unchanged: number }>(counts: T): T => ({
  ...counts,
  update: counts.update + counts.unchanged,
  unchanged: 0,
});

/* ---------------------------------------------------------------- reads */

/** The columns of the People file, for the header row. */
export const importTemplate = operation(z.object({}), async () =>
  PEOPLE_COLUMNS.filter((column) => !REFUSED_COLUMNS.has(column.key)).map(
    ({ key, label, required, aliases, help, examples }) => ({
      key,
      label,
      required,
      aliases,
      help: key === 'agency' ? 'The name of an agency that is in Crew.' : help,
      examples,
    }),
  ),
);

export const importGet = operation(batchOnly, async (data, ctx) => {
  const { batch, options: chosen, columns } = await ownBatch(ctx, data.batchId);
  const { createdBy: _owner, createdByName: _name, ...rest } = batch;
  void _owner;
  void _name;
  return { ...rest, counts: countsFor(batch.counts), options: chosen, columns };
});

export const importRows = operation(
  z.object({
    batchId,
    action: z.enum(['create', 'update', 'lookalike', 'error', 'problems', 'all']).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  async (data, ctx) => {
    const wanted = data.action ?? 'problems';
    const rows = (await ownBatch(ctx, data.batchId)).rows.map((row) =>
      THERE.has(row.action) ? { ...row, action: 'update' as const, changes: [] } : row,
    );
    const found = rows.filter(
      (row) => wanted === 'all' || (wanted === 'problems' ? row.action !== 'create' : row.action === wanted),
    );
    const offset = data.offset ?? 0;
    return { total: found.length, rows: found.slice(offset, offset + (data.limit ?? 50)) };
  },
);

/* ---------------------------------------------------------------- writes */

export const importCreate = operation(
  z.object({
    name: z.string().trim().min(1).max(150).optional(),
    headers: importHeaders,
    columns: importColumns,
    options: options.optional(),
  }),
  async (data, ctx) => {
    if (data.columns.some((column) => column !== null && REFUSED_COLUMNS.has(column)))
      throw forbidden(COLUMNS_REFUSED);
    const { id } = await createImportBatch(ctx, {
      stream: 'people',
      fileName: `${MARK}${data.name ?? 'people'}`,
      fileSize: 0,
      headers: data.headers,
      columns: data.columns,
      // Agencies are made one by one, never by a name in a file.
      options: { ...data.options, makeAgencies: false },
    });
    return importGet.run({ batchId: id }, ctx);
  },
);

export const importAddRows = operation(
  z.object({
    batchId,
    rows: z
      .array(
        z.object({
          n: z.number().int().min(2).max(10_000_000),
          cells: z.array(z.string().max(2000)).max(200),
        }),
      )
      .min(1)
      .max(MAX_CHUNK_ROWS),
  }),
  async (data, ctx) => {
    const { batch } = await ownBatch(ctx, data.batchId);
    if (batch.totalRows + data.rows.length > MAX_TOKEN_ROWS)
      throw invalid(
        `An API token can import up to ${MAX_TOKEN_ROWS} people in one file. Split it into more files.`,
      );
    return addImportRows(
      ctx,
      data.batchId,
      data.rows.map((row) => ({ rowNumber: row.n, cells: row.cells })),
    );
  },
);

export const importCheck = operation(
  z.object({ batchId, options: options.optional() }),
  async (data, ctx) => {
    await ownBatch(ctx, data.batchId);
    return countsFor(await checkImport(ctx, data.batchId, { ...data.options, makeAgencies: false }));
  },
);

export const importCommit = operation(batchOnly, async (data, ctx) => {
  // A person can change the options of any import on its page, so this is asked again here.
  if ((await ownBatch(ctx, data.batchId)).options.makeAgencies) throw forbidden(NO_AGENCIES);
  const done = await commitImport(ctx, data.batchId);
  // Counted while bringing them in, so it is what really happened. Throwing undoes it.
  if (done.update + done.unchanged > 0) throw forbidden(ADDS_ONLY);
  return done;
});

export const importUndo = operation(batchOnly, async (data, ctx) => {
  await ownBatch(ctx, data.batchId);
  return undoImport(ctx, data.batchId);
});

/** Throws away a file that was never brought in, so it does not stay on the import page. */
export const importDiscard = operation(batchOnly, async (data, ctx) => {
  await ownBatch(ctx, data.batchId);
  await discardImport(ctx, data.batchId);
  return { discarded: true };
});

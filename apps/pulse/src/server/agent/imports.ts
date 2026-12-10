/**
 * CSV imports for a platform API token: the import center's own steps (open, add rows, check, save,
 * undo), kept to imports a token opened. A token cannot save, undo or throw away a file that a person
 * put in, even when that person owns the token.
 *
 * A token's import only adds. Changing rows through a file skips what the other actions check (versions,
 * plans with lines, notes, owners), and the old values are gone when the undo window ends.
 */
import 'server-only';
import { z } from 'zod';
import {
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  createImportBatch,
  discardImportBatch,
  getImportBatch,
  listImportRows,
  listImportStreams,
  undoImportBatch,
} from '@/server/domain';
import type { DomainContext } from '@/server/domain/_shared';
import { forbidden, notFound } from '@/server/errors';
import { IMPORT_ACTIONS } from '@/features/imports/types';
import { anyStreamDef } from '@/lib/csv/streams';
import { STREAM_IDS, type StreamId } from '@/lib/streams';
import { operation } from '@/server/operations/_operation';
import { appendRowsSchema, checkImportSchema, createImportSchema } from '@/server/operations/imports';

/** How an import that a token opened is told apart. People see it as the file name. */
const MARK = 'API token: ';

/** Time clock punches belong to the people who made them, and goals are the owner's to set. */
const LEFT_OUT = ['time_punches', 'goals'] as const;
type AgentStream = Exclude<StreamId, (typeof LEFT_OUT)[number]>;
const isAgentStream = (id: StreamId): id is AgentStream => !(LEFT_OUT as readonly string[]).includes(id);
const AGENT_STREAMS = STREAM_IDS.filter(isAgentStream);
const stream = z.enum(AGENT_STREAMS as [AgentStream, ...AgentStream[]]);

/** Columns that link to a record in another app, or say who owns a job. A token sets neither. */
const REFUSED_COLUMNS = new Set(['wms_work_order', 'crm_deal_id', 'project_key', 'task', 'owner_email']);
export const COLUMNS_REFUSED =
  'An API token cannot import links to other apps or who owns a job. Set the work order, deal, project, task and owner columns to null.';
export const ADDS_ONLY =
  'An API token can only import new rows. Some rows here would change what is there: leave them out, or change those records one by one.';

const batchId = z.guid('That id is not valid.');
const batchOnly = z.object({ batchId });
/** A large file takes the database minutes, not seconds. The route allows 300. */
export const IMPORT_TIMEOUT_SECONDS = 240;

async function ownBatch(ctx: DomainContext, id: string) {
  const batch = await getImportBatch(ctx, id);
  if (batch.createdBy !== ctx.userId || !batch.fileName?.startsWith(MARK)) throw notFound('That import');
  if (!isAgentStream(batch.stream)) throw forbidden('An API token cannot import this kind of file.');
  return batch;
}

function assertColumns(mapping: readonly (string | null)[]): void {
  if (mapping.some((column) => column !== null && REFUSED_COLUMNS.has(column)))
    throw forbidden(COLUMNS_REFUSED);
}

/* ---------------------------------------------------------------- reads */

export const importStreams = operation(z.object({}), async (_data, ctx) =>
  (await listImportStreams(ctx)).filter((row) => isAgentStream(row.stream)),
);

/** The columns of one kind of file, for the header row. */
export const importTemplate = operation(z.object({ stream }), async (data) =>
  anyStreamDef(data.stream)
    .columns.filter((column) => !REFUSED_COLUMNS.has(column.key))
    .map(({ key, type, required, label, help, values, examples }) => ({
      key,
      type,
      required,
      label,
      help,
      values: values ?? null,
      example: examples[0],
    })),
);

export const importGet = operation(batchOnly, (data, ctx) => ownBatch(ctx, data.batchId));

export const importRows = operation(
  z.object({
    batchId,
    action: z.enum([...IMPORT_ACTIONS, 'problems', 'all']).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  async (data, ctx) => {
    await ownBatch(ctx, data.batchId);
    return listImportRows(ctx, data.batchId, {
      action: data.action ?? 'problems',
      offset: data.offset ?? 0,
      limit: data.limit ?? 50,
    });
  },
);

/* ---------------------------------------------------------------- writes */

export const importCreate = operation(
  z.object({
    stream,
    name: z.string().trim().min(1).max(150).optional(),
    headers: createImportSchema.shape.headers,
  }),
  async (data, ctx) => {
    const { batch } = await createImportBatch(
      ctx,
      { stream: data.stream, fileName: `${MARK}${data.name ?? data.stream}`, headers: data.headers },
      { clearOldNamed: MARK },
    );
    return batch;
  },
);

export const importAddRows = operation(
  z.object({ batchId, ...appendRowsSchema.shape }),
  async (data, ctx) => {
    await ownBatch(ctx, data.batchId);
    return appendImportRows(ctx, data.batchId, data.rows, { done: data.done });
  },
);

export const importCheck = operation(
  z.object({ batchId, ...checkImportSchema.omit({ savePresetAs: true }).shape }),
  async (data, ctx) => {
    const before = await ownBatch(ctx, data.batchId);
    assertColumns(data.mapping ?? before.mapping);
    // Records a file only names (a client, a labor class) are made when the call says so, never by default.
    return checkImportBatch(ctx, data.batchId, {
      mapping: data.mapping,
      options: {
        ...data.options,
        createMissing: data.options?.createMissing ?? false,
        createLaborClasses: data.options?.createLaborClasses ?? false,
      },
    });
  },
);

export const importCommit = operation(batchOnly, async (data, ctx) => {
  assertColumns((await ownBatch(ctx, data.batchId)).mapping);
  const done = await commitImportBatch(ctx, data.batchId);
  // Counted while saving, so it is what really happened. Throwing undoes it.
  if (done.counts.update > 0) throw forbidden(ADDS_ONLY);
  return done;
});

export const importUndo = operation(batchOnly, async (data, ctx) => {
  await ownBatch(ctx, data.batchId);
  return undoImportBatch(ctx, data.batchId);
});

/** Throws away a file that was never saved, so it does not count against the open imports. */
export const importDiscard = operation(batchOnly, async (data, ctx) => {
  await ownBatch(ctx, data.batchId);
  await discardImportBatch(ctx, data.batchId);
  return { discarded: true };
});

/**
 * Pulse import tools, for many rows at once. `pulse_import_check` puts a file on the Pulse import page
 * and checks every row against what is there; that is Pulse's own dry run and saves no records.
 * `pulse_import_save` then saves it whole, and `pulse_import_undo` takes it back out for 7 days. An
 * import only adds: a file with rows that would change what is there is refused.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ImportInfo, PulseApi } from './pulse-api.js';
import { answer, CHANGE, dryRunArg, READ, Refusal, WRITE, type Runner } from './write-run.js';

const MAX_ROWS = 5_000;
/** Under Pulse's own 1,000 rows and 1 MB for one part of a file. */
const PART_ROWS = 500;
const PART_BYTES = 500_000;

const streamArg = z.string().trim().min(1).max(40);
const importArg = z.string().describe('import_id from pulse_import_check.');
const mappingArg = z
  .record(z.string(), z.string().nullable())
  .optional()
  .describe(
    'Header name to column key, or null to leave the column out. Headers not named here stay as Pulse matched them.',
  );
const optionsArg = {
  mode: z.enum(['all_or_nothing', 'skip_bad_rows']).optional().describe('Default all_or_nothing.'),
  date_order: z.enum(['MDY', 'DMY']).optional().describe('How 3/4/2026 is read.'),
  create_missing: z
    .boolean()
    .optional()
    .describe(
      'Default false. True: make the clients, job types and items the file names and Pulse does not have.',
    ),
  create_labor_classes: z
    .boolean()
    .optional()
    .describe(
      'Default false. True: make the labor classes too. They cost the default rate until they have their own.',
    ),
  lookalikes: z.enum(['skip', 'add']).optional().describe('Rows that look the same as one that is there.'),
};
type OptionArgs = z.infer<z.ZodObject<typeof optionsArg>>;

interface ImportRow {
  readonly rowNumber: number;
  readonly action: string | null;
  readonly cells: readonly string[];
  readonly messages: readonly {
    readonly level: string;
    readonly message?: string;
    readonly text?: string;
    readonly column?: string | null;
  }[];
  readonly changes: readonly unknown[];
}

export interface RowPart {
  readonly rows: readonly { readonly n: number; readonly cells: readonly string[] }[];
}

/** Rows in parts small enough to send, numbered like a spreadsheet with the header in row 1. */
export function partsOf(rows: readonly (readonly string[])[]): RowPart[] {
  const parts: { rows: { n: number; cells: readonly string[] }[] }[] = [];
  let bytes = 0;
  rows.forEach((cells, index) => {
    const size = Buffer.byteLength(JSON.stringify(cells), 'utf8') + 20;
    const last = parts.at(-1);
    if (!last || last.rows.length >= PART_ROWS || bytes + size > PART_BYTES) {
      parts.push({ rows: [] });
      bytes = 0;
    }
    parts.at(-1)!.rows.push({ n: index + 2, cells });
    bytes += size;
  });
  return parts;
}

function mappingOf(
  info: ImportInfo,
  wanted: Readonly<Record<string, string | null>> | undefined,
): (string | null)[] | undefined {
  if (!wanted) return undefined;
  const unknown = Object.keys(wanted).filter((header) => !info.headers.includes(header));
  if (unknown.length > 0)
    throw new Refusal(
      `The file has no column ${unknown.map((header) => `"${header}"`).join(', ')}. It has: ${info.headers.join(', ')}.`,
    );
  return info.headers.map((header, index) =>
    Object.hasOwn(wanted, header) ? wanted[header]! : (info.mapping[index] ?? null),
  );
}

const optionsOf = (args: OptionArgs) => {
  const options = {
    mode: args.mode,
    dateOrder: args.date_order,
    createMissing: args.create_missing,
    createLaborClasses: args.create_labor_classes,
    lookalikes: args.lookalikes,
  };
  return Object.values(options).some((value) => value !== undefined) ? options : undefined;
};

const shown = (info: ImportInfo) => ({
  import_id: info.id,
  stream: info.stream,
  status: info.status,
  rows: info.totalRows,
  counts: info.counts,
  columns: Object.fromEntries(info.headers.map((header, index) => [header, info.mapping[index] ?? null])),
  will_create: info.willCreate,
  missing_labor_classes: info.missingLaborClasses,
  problems: info.problems,
});

export function registerPulseImportTools(server: McpServer, api: PulseApi, run: Runner): void {
  server.registerTool(
    'pulse_import_columns',
    {
      title: 'Get Pulse import columns',
      description: 'What can be imported into Pulse, or the columns of one kind of file (stream).',
      inputSchema: { stream: streamArg.optional() },
      annotations: READ,
    },
    (args) =>
      answer(async () =>
        args.stream
          ? { stream: args.stream, columns: await api.read('imports.template', { stream: args.stream }) }
          : { streams: await api.read('imports.streams') },
      ),
  );

  server.registerTool(
    'pulse_import_check',
    {
      title: 'Check a Pulse import',
      description: `Put rows on the Pulse import page and check every one against what is there. Saves no records. Give stream, headers and rows (up to ${MAX_ROWS}) for a new file, or import_id to check one again with other columns or options (give every option again). Rows that would change what is there (counts.update) must be left out. Then read pulse_import_rows for the problems, and save with pulse_import_save.`,
      inputSchema: {
        import_id: importArg.optional(),
        stream: streamArg.optional().describe('Kind of file (pulse_import_columns).'),
        name: z.string().trim().min(1).max(150).optional().describe('What the import is called in Pulse.'),
        headers: z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional(),
        rows: z
          .array(z.array(z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).max(200))
          .min(1)
          .max(MAX_ROWS)
          .optional(),
        mapping: mappingArg,
        ...optionsArg,
      },
      annotations: WRITE,
    },
    (args) =>
      answer(async () => {
        const isNew = args.import_id === undefined;
        if (isNew !== (args.stream !== undefined && args.headers !== undefined && args.rows !== undefined)) {
          throw new Refusal(
            'Give stream, headers and rows for a new file, or import_id for one that is there.',
          );
        }
        const info = isNew
          ? await open(args.stream!, args.headers!, args.rows!, args.name)
          : await api.read<ImportInfo>('imports.get', { batchId: args.import_id });
        const checked = await api
          .write<ImportInfo>(
            'imports.check',
            { batchId: info.id, mapping: mappingOf(info, args.mapping), options: optionsOf(args) },
            false,
          )
          .catch((error: unknown) => {
            if (isNew && error instanceof Error)
              error.message += `\nThe file is on the import page as ${info.id}: check it again with import_id, or take it off with pulse_import_discard.`;
            throw error;
          });
        return { records_saved: 0, ...shown(checked) };
      }),
  );

  async function open(
    stream: string,
    headers: readonly string[],
    rows: readonly (readonly (string | number | boolean | null)[])[],
    name?: string,
  ): Promise<ImportInfo> {
    if (new Set(headers).size !== headers.length)
      throw new Refusal('Two columns have the same header. Give each its own.');
    const wide = rows.findIndex((row) => row.length > headers.length);
    if (wide >= 0)
      throw new Refusal(`Row ${wide + 2} (the header is row 1) has more cells than there are headers.`);
    const cells = rows.map((row) => row.map((cell) => (cell === null ? '' : String(cell))));
    const info = await api.write<ImportInfo>('imports.create', { stream, name, headers }, false);
    const parts = partsOf(cells);
    try {
      for (const [index, part] of parts.entries()) {
        await api.write(
          'imports.add_rows',
          { batchId: info.id, rows: part.rows, done: index === parts.length - 1 },
          false,
        );
      }
    } catch (error: unknown) {
      // Half a file is of no use, and it would take one of the few open places on the import page.
      const gone = await api.write('imports.discard', { batchId: info.id }, false).then(
        () => true,
        () => false,
      );
      if (error instanceof Error)
        error.message += gone
          ? '\nThe file was not sent whole, so it was taken off the import page. Try again.'
          : `\nPart of the file is on the import page as ${info.id}: take it off with pulse_import_discard.`;
      throw error;
    }
    return info;
  }

  server.registerTool(
    'pulse_import_rows',
    {
      title: 'Read Pulse import rows',
      description:
        'The rows of a checked import with what would happen to each and why. Default: only those with problems.',
      inputSchema: {
        import_id: importArg,
        show: z
          .enum(['problems', 'all', 'create', 'update', 'unchanged', 'lookalike', 'skip', 'error'])
          .optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional().describe('Default 50.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const page = await api.read<{ rows: readonly ImportRow[]; total: number }>('imports.rows', {
          batchId: args.import_id,
          action: args.show,
          offset: args.offset,
          limit: args.limit,
        });
        return {
          total: page.total,
          rows: page.rows.map((row) => ({
            row: row.rowNumber,
            action: row.action,
            cells: row.cells,
            messages: row.messages,
            ...(row.changes.length > 0 && { changes: row.changes }),
          })),
        };
      }),
  );

  server.registerTool(
    'pulse_import_save',
    {
      title: 'Save a Pulse import',
      description:
        'Save a checked import: every new row, or none. It can be undone for 7 days. Refused when a row would change what is there, and for closed months.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_import_save', args, async (save) => {
        const done = await save((dry) =>
          api.write<ImportInfo>('imports.commit', { batchId: args.import_id }, dry),
        );
        return { ...shown(done), undo_until: done.undoUntil };
      }),
  );

  server.registerTool(
    'pulse_import_undo',
    {
      title: 'Undo a Pulse import',
      description:
        'Take a saved import back out: rows it changed get their old values, rows it made go away. Rows someone changed since are left alone.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_import_undo', args, async (save) => {
        const done = await save((dry) =>
          api.write<ImportInfo>('imports.undo', { batchId: args.import_id }, dry),
        );
        return { import_id: done.id, status: done.status, rows_left_alone: done.undoLeft };
      }),
  );

  server.registerTool(
    'pulse_import_discard',
    {
      title: 'Discard a Pulse import',
      description: 'Take a file that was never saved off the Pulse import page.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_import_discard', args, async (save) => {
        await save((dry) => api.write('imports.discard', { batchId: args.import_id }, dry));
        return { import_id: args.import_id, discarded: true };
      }),
  );
}

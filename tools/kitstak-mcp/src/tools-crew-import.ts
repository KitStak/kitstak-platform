/**
 * Crew import tools, for many people at once. `crew_import_check` puts a file on the Crew import page
 * and checks every row against what is there; that saves no people. `crew_import_save` then adds them,
 * and `crew_import_undo` takes them back out for 7 days. An import only adds people.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { CrewApi } from './crew-api.js';
import { partsOf } from './tools-pulse-import.js';
import { answer, CHANGE, dryRunArg, READ, Refusal, WRITE, type Runner } from './write-run.js';

const MAX_ROWS = 1_000;
const importArg = z.string().describe('import_id from crew_import_check.');

interface Column {
  readonly key: string;
  readonly required: boolean;
  /** Other header names people use for it. */
  readonly aliases?: readonly string[];
}

interface ImportInfo {
  readonly id: string;
  readonly fileName: string | null;
  readonly status: string;
  readonly totalRows: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly undoUntil: string | null;
  readonly columns?: readonly (string | null)[];
}

interface ImportRow {
  readonly rowNumber: number;
  readonly action: string | null;
  readonly cells: Readonly<Record<string, string>>;
  readonly messages: readonly {
    readonly column: string | null;
    readonly level: string;
    readonly message: string;
  }[];
}

const plain = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

/**
 * For each header, the column it feeds: what the caller said, else a column of that name. A header that
 * matches nothing is never left out without a word: the caller says what it is, or null.
 */
export function columnsFor(
  headers: readonly string[],
  known: readonly Column[],
  mapping: Readonly<Record<string, string | null>> = {},
): (string | null)[] {
  const unknown = Object.keys(mapping).filter((header) => !headers.includes(header));
  if (unknown.length > 0)
    throw new Refusal(
      `The file has no column ${unknown.map((header) => `"${header}"`).join(', ')}. It has: ${headers.join(', ')}.`,
    );
  const names = new Map(
    known.flatMap((column) =>
      [...(column.aliases ?? []), column.key].map((name) => [plain(name), column.key] as const),
    ),
  );
  const lost = headers.filter((header) => !Object.hasOwn(mapping, header) && !names.has(plain(header)));
  if (lost.length > 0) {
    throw new Refusal(
      `Say with mapping what ${lost.map((header) => `"${header}"`).join(', ')} is, or null to leave it out. The columns are: ${known.map((column) => column.key).join(', ')}. Pay, emergency contacts and badges cannot be imported here.`,
    );
  }
  const columns = headers.map((header) =>
    Object.hasOwn(mapping, header) ? mapping[header]! : names.get(plain(header))!,
  );
  const missing = known.filter((column) => column.required && !columns.includes(column.key));
  if (missing.length > 0)
    throw new Refusal(`Say with mapping which header is ${missing.map((column) => column.key).join(', ')}.`);
  return columns;
}

const shown = (info: ImportInfo) => ({
  import_id: info.id,
  name: info.fileName,
  status: info.status,
  rows: info.totalRows,
  counts: info.counts,
  columns: info.columns,
});

export function registerCrewImportTools(server: McpServer, api: CrewApi, run: Runner): void {
  server.registerTool(
    'crew_import_columns',
    {
      title: 'Get Crew import columns',
      description:
        'The columns of the People file for Crew. Pay, emergency contacts and badges cannot be imported here.',
      inputSchema: {},
      annotations: READ,
    },
    () => answer(async () => ({ columns: await api.read('imports.template') })),
  );

  server.registerTool(
    'crew_import_check',
    {
      title: 'Check a Crew people import',
      description: `Put people on the Crew import page and check every row against what is there. Saves no people. Give headers and rows (up to ${MAX_ROWS}) for a new file, or import_id to check one again. Agencies, sites, areas and labor classes must be there first. Rows for someone who is there already (counts.update) must be left out. Then read crew_import_rows for the problems, and save with crew_import_save.`,
      inputSchema: {
        import_id: importArg.optional(),
        name: z.string().trim().min(1).max(150).optional().describe('What the import is called in Crew.'),
        headers: z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional(),
        rows: z
          .array(z.array(z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).max(200))
          .min(1)
          .max(MAX_ROWS)
          .optional(),
        mapping: z
          .record(z.string(), z.string().nullable())
          .optional()
          .describe(
            'Header name to column key, or null to leave the column out. Needed for each header that is not a name Crew knows.',
          ),
        mode: z
          .enum(['all', 'skip'])
          .optional()
          .describe('all (default): nothing is saved when a row has an error. skip: bad rows are left out.'),
        make_numbers: z.boolean().optional().describe('Default true: make numbers for temps without one.'),
      },
      annotations: WRITE,
    },
    (args) =>
      answer(async () => {
        const isNew = args.import_id === undefined;
        if (isNew !== (args.headers !== undefined && args.rows !== undefined))
          throw new Refusal('Give headers and rows for a new file, or import_id for one that is there.');
        if (!isNew && args.mapping)
          throw new Refusal('The columns of a file are set when it is new. Discard it and send it again.');
        const options = { mode: args.mode, makeNumbers: args.make_numbers };
        const id = isNew
          ? (await open(args.headers!, args.rows!, args.mapping, args.name)).id
          : args.import_id!;
        await api.write('imports.check', { batchId: id, options }, false).catch((error: unknown) => {
          if (isNew && error instanceof Error)
            error.message += `\nThe file is on the import page as ${id}: check it again with import_id, or take it off with crew_import_discard.`;
          throw error;
        });
        return { people_saved: 0, ...shown(await api.read<ImportInfo>('imports.get', { batchId: id })) };
      }),
  );

  async function open(
    headers: readonly string[],
    rows: readonly (readonly (string | number | boolean | null)[])[],
    mapping: Readonly<Record<string, string | null>> | undefined,
    name?: string,
  ): Promise<ImportInfo> {
    if (new Set(headers).size !== headers.length)
      throw new Refusal('Two columns have the same header. Give each its own.');
    const wide = rows.findIndex((row) => row.length > headers.length);
    if (wide >= 0)
      throw new Refusal(`Row ${wide + 2} (the header is row 1) has more cells than there are headers.`);
    const columns = columnsFor(headers, await api.read<readonly Column[]>('imports.template'), mapping);
    const cells = rows.map((row) => row.map((cell) => (cell === null ? '' : String(cell))));
    const info = await api.write<ImportInfo>('imports.create', { name, headers, columns }, false);
    try {
      for (const part of partsOf(cells))
        await api.write('imports.add_rows', { batchId: info.id, rows: part.rows }, false);
    } catch (error: unknown) {
      // Half a file is of no use on the import page.
      const gone = await api.write('imports.discard', { batchId: info.id }, false).then(
        () => true,
        () => false,
      );
      if (error instanceof Error)
        error.message += gone
          ? '\nThe file was not sent whole, so it was taken off the import page. Try again.'
          : `\nPart of the file is on the import page as ${info.id}: take it off with crew_import_discard.`;
      throw error;
    }
    return info;
  }

  server.registerTool(
    'crew_import_rows',
    {
      title: 'Read Crew import rows',
      description:
        'The rows of a checked import with what would happen to each and why. Default: only those with problems.',
      inputSchema: {
        import_id: importArg,
        show: z.enum(['problems', 'all', 'create', 'update', 'lookalike', 'error']).optional(),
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
          })),
        };
      }),
  );

  server.registerTool(
    'crew_import_save',
    {
      title: 'Save a Crew people import',
      description:
        'Add the new people of a checked import. It can be undone for 7 days. Refused when a row is someone who is there already.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_import_save', args, async (save) => {
        const done = await save((dry) =>
          api.write<{ written: number; create: number; lookalike: number; error: number }>(
            'imports.commit',
            { batchId: args.import_id },
            dry,
          ),
        );
        return {
          import_id: args.import_id,
          people_added: done.written,
          left_out_look_the_same: done.lookalike,
          left_out_with_errors: done.error,
        };
      }),
  );

  server.registerTool(
    'crew_import_undo',
    {
      title: 'Undo a Crew people import',
      description:
        'Take the people of a saved import back out, all or none. Refused when one of them was changed or scheduled since.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_import_undo', args, async (save) => {
        const done = await save((dry) =>
          api.write<{ removed: number }>('imports.undo', { batchId: args.import_id }, dry),
        );
        return { import_id: args.import_id, people_taken_out: done.removed };
      }),
  );

  server.registerTool(
    'crew_import_discard',
    {
      title: 'Discard a Crew people import',
      description: 'Take a file that was never saved off the Crew import page.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_import_discard', args, async (save) => {
        await save((dry) => api.write('imports.discard', { batchId: args.import_id }, dry));
        return { import_id: args.import_id, discarded: true };
      }),
  );
}

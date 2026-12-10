/**
 * Ledger setup imports: customers, vendors, items, accounts and tax rates, many at once.
 * `ledger_import_check` puts a file on the Ledger import page and checks every row against what is
 * there; that saves no records. `ledger_import_save` then adds them. An import only adds, and Ledger
 * has no undo for one.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { LedgerApi } from './ledger-api.js';
import { answer, CHANGE, dryRunArg, READ, Refusal, WRITE, type Runner } from './write-run.js';

const MAX_ROWS = 1_000;
/** Under the 1 MB Ledger takes in one call. */
const MAX_BYTES = 900_000;
const streamArg = z.enum(['customers', 'vendors', 'items', 'accounts', 'tax_rates']);
const importArg = z.string().describe('import_id from ledger_import_check.');

interface ImportInfo {
  readonly id: string;
  readonly stream: string;
  readonly status: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly headers: readonly { readonly header: string; readonly column: string | null }[];
}

interface ImportRow {
  readonly rowNumber: number;
  readonly key: string;
  readonly action: string;
  readonly issues: readonly unknown[];
  readonly changes: readonly string[];
}

const shown = (info: ImportInfo) => ({
  import_id: info.id,
  stream: info.stream,
  status: info.status,
  counts: info.counts,
  columns: Object.fromEntries(info.headers.map((use) => [use.header, use.column])),
});

export function registerLedgerImportTools(server: McpServer, api: LedgerApi, run: Runner): void {
  server.registerTool(
    'ledger_import_columns',
    {
      title: 'Get Ledger import columns',
      description:
        'The columns of one kind of Ledger setup file, and how a row finds the record that is there.',
      inputSchema: { stream: streamArg },
      annotations: READ,
    },
    (args) => answer(() => api.read('imports.template', { stream: args.stream })),
  );

  server.registerTool(
    'ledger_import_check',
    {
      title: 'Check a Ledger import',
      description: `Put rows on the Ledger import page and check every one against what is there (up to ${MAX_ROWS}). Saves no records. Headers are matched by name. One that Ledger does not know is refused unless it is in leave_out. Rows that would change what is there (counts.update) must be left out. Then read ledger_import_rows for the problems, and save with ledger_import_save.`,
      inputSchema: {
        stream: streamArg,
        name: z.string().trim().min(1).max(150).optional().describe('What the import is called in Ledger.'),
        headers: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
        leave_out: z
          .array(z.string().trim().max(200))
          .max(100)
          .optional()
          .describe('Headers to leave out on purpose, with their cells.'),
        rows: z
          .array(z.array(z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).max(100))
          .min(1)
          .max(MAX_ROWS),
      },
      annotations: WRITE,
    },
    (args) =>
      answer(async () => {
        if (new Set(args.headers).size !== args.headers.length)
          throw new Refusal('Two columns have the same header. Give each its own.');
        const wide = args.rows.findIndex((row) => row.length > args.headers.length);
        if (wide >= 0)
          throw new Refusal(`Row ${wide + 2} (the header is row 1) has more cells than there are headers.`);
        // Every row as wide as the header, so a short one reads the same as one with empty cells.
        const rows = args.rows.map((row) =>
          args.headers.map((_, index) =>
            row[index] === null || row[index] === undefined ? '' : String(row[index]),
          ),
        );
        const body = {
          stream: args.stream,
          name: args.name,
          headers: args.headers,
          rows,
          leaveOut: args.leave_out,
        };
        if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BYTES)
          throw new Refusal('This file is too large for one call. Send it in parts.');
        return { records_saved: 0, ...shown(await api.write<ImportInfo>('imports.check', body, false)) };
      }),
  );

  server.registerTool(
    'ledger_import_rows',
    {
      title: 'Read Ledger import rows',
      description:
        'The rows of a checked import with what would happen to each and why. Default: only those with problems.',
      inputSchema: {
        import_id: importArg,
        show: z.enum(['problems', 'all', 'create', 'update', 'unchanged', 'error', 'skip']).optional(),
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
            record: row.key,
            action: row.action,
            ...(row.issues.length > 0 && { problems: row.issues }),
            ...(row.changes.length > 0 && { changes: row.changes }),
          })),
        };
      }),
  );

  server.registerTool(
    'ledger_import_save',
    {
      title: 'Save a Ledger import',
      description:
        'Add the new records of a checked import. There is no undo in Ledger, so look at the dry run with care. Refused when a row would change what is there.',
      inputSchema: {
        import_id: importArg,
        skip_bad_rows: z
          .boolean()
          .optional()
          .describe('Default false: nothing is saved when a row has a problem.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_import_save', args, async (save) => {
        const counts = await save((dry) =>
          api.write<Readonly<Record<string, number>>>(
            'imports.commit',
            { batchId: args.import_id, skipBadRows: args.skip_bad_rows },
            dry,
          ),
        );
        return {
          import_id: args.import_id,
          records_added: counts.create,
          unchanged: counts.unchanged,
          left_out: counts.error,
        };
      }),
  );

  server.registerTool(
    'ledger_import_discard',
    {
      title: 'Discard a Ledger import',
      description: 'Take a file that was never saved off the Ledger import page.',
      inputSchema: { import_id: importArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_import_discard', args, async (save) => {
        await save((dry) => api.write('imports.discard', { batchId: args.import_id }, dry));
        return { import_id: args.import_id, discarded: true };
      }),
  );
}

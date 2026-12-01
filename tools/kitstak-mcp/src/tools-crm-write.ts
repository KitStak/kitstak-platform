/**
 * CRM write tools. Every change goes through the CRM's own API as the token's owner, so the owner's
 * role, the plan, validation, activity and automations all apply (docs/integration/AGENT_WRITE_API.md).
 *
 * `dry_run` is true unless the caller says false, and false is refused until a dry run of exactly the
 * same change has passed. That dry run is used up by the save, so repeating a save (after a timeout,
 * say) needs a new look first. A dry run is the real write, rolled back by the CRM.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CrmApi, CrmApiError, type CrmBoard, type CrmGroup, type CrmItem } from './crm-api.js';
import { convertFields, findColumn, textDoc, type CrmColumn } from './crm-values.js';
import { fail, json } from './util.js';

/** Records one crm_create_items call may make. The API makes all of them or none. */
export const MAX_BATCH = 100;

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Overwrites a field or hides a record. The CRM keeps the old value in the record's activity. */
const CHANGE = { ...WRITE, destructiveHint: true };
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const dryRunArg = z
  .boolean()
  .optional()
  .describe('Default true: check the change and save nothing. Pass false to save, after a dry run of exactly this change passed.');
const boardArg = z.string().min(1).describe('Board id, or its exact name.');
const itemArg = z.string().uuid().describe('Record id from crm_search_items.');
const fieldsArg = z
  .record(z.string(), z.unknown())
  .describe(
    'Field values by column title, e.g. {"Stage": "Won", "Close date": "2026-12-01", "Owner": "pat@acme.com"}. Labels and people by name or email; connected records by id; null clears a field.',
  );

const SIDE_EFFECTS = 'Board automations and notifications run as they do in the CRM.';

type ToolReply = ReturnType<typeof json>;
/** Sends one change, as a dry run or for real. */
type Save = <T>(method: 'POST' | 'PATCH', path: string, body: unknown) => Promise<T>;
type BoardShape = { readonly board: CrmBoard; readonly columns: readonly CrmColumn[]; readonly groups: readonly CrmGroup[] };

class Refusal extends Error {}

export function registerCrmWriteTools(server: McpServer, api: CrmApi): void {
  const passed = new Set<string>();

  /** Runs a tool: the dry run rule, and plain words for every refusal. */
  async function run(
    tool: string,
    args: Readonly<Record<string, unknown>> & { readonly dry_run?: boolean },
    work: (save: Save, dryRun: boolean) => Promise<Record<string, unknown>>,
  ): Promise<ToolReply> {
    const dryRun = args.dry_run !== false;
    const key = JSON.stringify([tool, canonical({ ...args, dry_run: undefined })]);
    let saved = false;
    const save: Save = async <T>(method: 'POST' | 'PATCH', path: string, body: unknown): Promise<T> => {
      // Used up before it is sent: after a save whose answer is lost, the next try starts with a look.
      if (!dryRun) passed.delete(key);
      const reply = await api.write<T>(method, path, body, dryRun);
      saved = !dryRun;
      return reply;
    };
    try {
      if (!dryRun && !passed.has(key)) {
        throw new Refusal(`Do a dry run of exactly this change first (${tool} with the same values, dry_run left out), then pass dry_run: false.`);
      }
      const result = await work(save, dryRun);
      if (dryRun) passed.add(key);
      return json(dryRun ? { dry_run: true, saved: false, ...result } : { dry_run: false, saved: true, ...result });
    } catch (error: unknown) {
      // The CRM confirmed the save, so whatever failed after it must not look like a failed save.
      if (saved) return json({ dry_run: false, saved: true, note: 'Saved, but the answer could not be read. Look the record up; do not save it again.' });
      return refusalReply(error);
    }
  }

  async function findBoard(board: string): Promise<CrmBoard> {
    const boards = await api.read<CrmBoard[]>('/api/v1/boards');
    const matches = boards.filter((entry) => entry.id === board || entry.name === board);
    if (matches.length > 1) throw new Refusal(`More than one board is called "${board}". Use its id: ${matches.map((entry) => entry.id).join(', ')}.`);
    if (!matches[0]) throw new Refusal(`No board "${board}" that this token can open.`);
    return matches[0];
  }

  async function shapeOf(board: CrmBoard): Promise<BoardShape> {
    const [columns, groups] = await Promise.all([api.columns(board.id), api.groups(board.id)]);
    return { board, columns, groups };
  }

  function groupIdOf(groups: readonly CrmGroup[], group: string): string {
    const matches = groups.filter((entry) => entry.id === group || entry.title === group);
    if (matches.length !== 1) {
      throw new Refusal(
        matches.length === 0
          ? `No group "${group}". Groups: ${groups.map((entry) => entry.title).join(', ')}.`
          : `More than one group is called "${group}". Use its id: ${matches.map((entry) => entry.id).join(', ')}.`,
      );
    }
    return matches[0]!.id;
  }

  async function valuesFor(
    rows: readonly { readonly label: string; readonly fields?: Readonly<Record<string, unknown>> }[],
    columns: readonly CrmColumn[],
  ): Promise<Readonly<Record<string, unknown>>[]> {
    const named = new Set(rows.flatMap((row) => Object.keys(row.fields ?? {})));
    const needsPeople = [...named].some((field) => {
      const column = findColumn(columns, field);
      return typeof column !== 'string' && column.type === 'people';
    });
    const members = needsPeople ? await api.members() : [];
    const converted = rows.map((row) => ({ label: row.label, ...convertFields(row.fields ?? {}, columns, members) }));
    const problems = converted.flatMap((row) => row.problems.map((problem) => `${row.label}, ${problem}`));
    if (problems.length > 0) {
      const shown = problems.slice(0, 30);
      const more = problems.length > shown.length ? [`... and ${problems.length - shown.length} more.`] : [];
      throw new Refusal(['Nothing was changed. Fix these first:', ...shown, ...more].join('\n'));
    }
    return converted.map((row) => row.values);
  }

  async function itemWithColumns(itemId: string): Promise<{ item: CrmItem; columns: CrmColumn[] }> {
    const detail = await api.read<{ item: CrmItem; columns: CrmColumn[] }>(`/api/v1/items/${itemId}`);
    const scope = detail.item.parentItemId ? 'subitem' : 'item';
    return { item: detail.item, columns: detail.columns.filter((column) => column.scope === scope) };
  }

  server.registerTool(
    'crm_get_board_fields',
    {
      title: 'Get CRM board fields',
      description: 'The columns (with labels) and groups of a board, as the API token sees it. Read this before you write to a board.',
      inputSchema: { board: boardArg },
      annotations: READ,
    },
    async ({ board }) => {
      try {
        const shape = await shapeOf(await findBoard(board));
        return json({
          board_id: shape.board.id,
          name: shape.board.name,
          kind: shape.board.kind,
          groups: shape.groups.map((group) => ({ id: group.id, title: group.title })),
          columns: shape.columns.map((column) => ({
            title: column.title,
            key: column.key,
            type: column.type,
            ...(column.scope === 'subitem' && { scope: 'subitem' }),
            ...(column.settings?.labels && { labels: column.settings.labels.map((label) => label.name).filter(Boolean) }),
          })),
        });
      } catch (error: unknown) {
        return refusalReply(error);
      }
    },
  );

  server.registerTool(
    'crm_create_items',
    {
      title: 'Create CRM records',
      description: `Create 1 to ${MAX_BATCH} records on a board, all or none. Look for existing ones with crm_search_items first. ${SIDE_EFFECTS}`,
      inputSchema: {
        board: boardArg,
        group: z.string().optional().describe('Group id or exact title. Default: the first group.'),
        items: z
          .array(z.object({ name: z.string().trim().min(1).max(2_000), fields: fieldsArg.optional() }))
          .min(1)
          .max(MAX_BATCH),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crm_create_items', args, async (save, dryRun) => {
        const { board, group, items } = args;
        const { board: found, columns, groups } = await shapeOf(await findBoard(board));
        const groupId = group === undefined ? undefined : groupIdOf(groups, group);
        const values = await valuesFor(
          items.map((item, index) => ({ label: `Record ${index + 1} (${item.name})`, fields: item.fields })),
          columns.filter((column) => column.scope === 'item'),
        );
        const made = await save<CrmItem[]>(
          'POST',
          `/api/v1/boards/${found.id}/items/bulk`,
          { ...(groupId && { groupId }), items: items.map((item, index) => ({ name: item.name, values: values[index] })) },
        );
        return {
          board: found.name,
          count: made.length,
          // Ids of a dry run are thrown away with it.
          records: made.map((item) => (dryRun ? { name: item.name, values: item.values } : { item_id: item.id, name: item.name })),
        };
      }),
  );

  server.registerTool(
    'crm_create_subitem',
    {
      title: 'Create CRM subitem',
      description: `Create a subitem under a record. ${SIDE_EFFECTS}`,
      inputSchema: { item_id: itemArg, name: z.string().trim().min(1).max(2_000), fields: fieldsArg.optional(), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('crm_create_subitem', args, async (save, dryRun) => {
        const { item_id, name, fields } = args;
        const { columns } = await api.read<{ columns: CrmColumn[] }>(`/api/v1/items/${item_id}`);
        const [values] = await valuesFor([{ label: name, fields }], columns.filter((column) => column.scope === 'subitem'));
        const made = await save<CrmItem>('POST', `/api/v1/items/${item_id}/subitems`, { name, values });
        return dryRun ? { name: made.name, values: made.values } : { item_id: made.id, name: made.name };
      }),
  );

  server.registerTool(
    'crm_update_item',
    {
      title: 'Update CRM record',
      description: `Change the name or fields of one record. Only the fields you give change. ${SIDE_EFFECTS}`,
      inputSchema: {
        item_id: itemArg,
        name: z.string().trim().min(1).max(2_000).optional(),
        fields: fieldsArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crm_update_item', args, async (save, dryRun) => {
        const { item_id, name, fields } = args;
        if (name === undefined && Object.keys(fields ?? {}).length === 0) throw new Refusal('Give a name or at least one field to change.');
        const { item, columns } = await itemWithColumns(item_id);
        const [values] = await valuesFor([{ label: item.name, fields }], columns);
        const saved = await save<CrmItem>('PATCH', `/api/v1/items/${item_id}`, { ...(name && { name }), values });
        const changed = Object.keys(values ?? {}).map((key) => ({
          field: columns.find((column) => column.key === key)?.title ?? key,
          before: ownValue(item.values, key),
          after: ownValue(saved.values, key),
        }));
        return {
          item_id,
          ...(name !== undefined && { name: { before: item.name, after: saved.name } }),
          changed,
        };
      }),
  );

  server.registerTool(
    'crm_move_item',
    {
      title: 'Move CRM record',
      description: `Move a record to another group (stage) of its board. ${SIDE_EFFECTS}`,
      inputSchema: { item_id: itemArg, group: z.string().min(1).describe('Group id or exact title.'), dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crm_move_item', args, async (save, dryRun) => {
        const { item_id, group } = args;
        const { item } = await itemWithColumns(item_id);
        const groups = await api.groups(item.boardId);
        const groupId = groupIdOf(groups, group);
        await save('POST', `/api/v1/items/${item_id}/move`, { groupId });
        const titleOf = (id: string) => groups.find((entry) => entry.id === id)?.title ?? null;
        return { item_id, name: item.name, from: titleOf(item.groupId), to: titleOf(groupId) };
      }),
  );

  server.registerTool(
    'crm_archive_item',
    {
      title: 'Archive CRM record',
      description: 'Archive a record, or bring one back from the archive or the trash. Nothing is deleted.',
      inputSchema: { item_id: itemArg, action: z.enum(['archive', 'restore']).default('archive'), dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crm_archive_item', args, async (save, dryRun) => {
        const { item_id, action } = args;
        await save('POST', `/api/v1/items/${item_id}/lifecycle`, { action });
        return { item_id, action };
      }),
  );

  server.registerTool(
    'crm_add_update',
    {
      title: 'Add CRM update',
      description: 'Add a plain text update (comment) to a record. People assigned to the record are notified, as in the CRM.',
      inputSchema: { item_id: itemArg, text: z.string().trim().min(1).max(20_000), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('crm_add_update', args, async (save, dryRun) => {
        const { item_id, text } = args;
        const saved = await save<{ id: string }>('POST', `/api/v1/items/${item_id}/updates`, { body: textDoc(text) });
        return { item_id, ...(!dryRun && { update_id: saved.id }) };
      }),
  );

  server.registerTool(
    'crm_create_board',
    {
      title: 'Create CRM board',
      description:
        'Create a board with no records. It starts with the columns Owner, Status and Date and two groups called "Group Title". Add more with crm_add_column and crm_add_group.',
      inputSchema: {
        workspace: z.string().min(1).describe('Workspace id or exact name.'),
        name: z.string().trim().min(1).max(255),
        kind: z.enum(['leads', 'contacts', 'accounts', 'deals', 'activities', 'projects', 'custom']).default('custom'),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crm_create_board', args, async (save, dryRun) => {
        const { workspace, name, kind } = args;
        const workspaces = await api.read<{ id: string; name: string }[]>('/api/v1/workspaces');
        const matches = workspaces.filter((entry) => entry.id === workspace || entry.name === workspace);
        if (matches.length !== 1) {
          throw new Refusal(`Name one workspace by id or exact name. Workspaces: ${workspaces.map((entry) => `${entry.name} (${entry.id})`).join(', ')}.`);
        }
        const board = await save<CrmBoard>('POST', '/api/v1/boards', { workspaceId: matches[0]!.id, name, kind, empty: true });
        return { name: board.name, kind: board.kind, workspace: matches[0]!.name, ...(!dryRun && { board_id: board.id }) };
      }),
  );

  server.registerTool(
    'crm_add_column',
    {
      title: 'Add CRM column',
      description: 'Add a column to a board. A status or dropdown column starts with the CRM defaults; add labels with crm_add_labels.',
      inputSchema: {
        board: boardArg,
        title: z.string().trim().min(1).max(255),
        type: z.enum([
          'text', 'long_text', 'status', 'people', 'date', 'timeline', 'number', 'currency', 'email', 'phone',
          'link', 'dropdown', 'tags', 'checkbox', 'rating', 'connect_boards', 'location', 'country',
        ]),
        connect_to: z.array(z.string()).max(20).optional().describe('connect_boards only: boards (id or exact name) it links to.'),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crm_add_column', args, async (save, dryRun) => {
        const { board, title, type, connect_to } = args;
        const { board: found, columns } = await shapeOf(await findBoard(board));
        if (columns.some((column) => column.scope === 'item' && column.title.trim().toLowerCase() === title.toLowerCase())) {
          throw new Refusal(`"${found.name}" already has a column called "${title}".`);
        }
        if ((type === 'connect_boards') !== (connect_to !== undefined && connect_to.length > 0)) {
          throw new Refusal('Give connect_to for a connect_boards column, and only for one.');
        }
        const targets = await Promise.all((connect_to ?? []).map((target) => findBoard(target)));
        const settings = type === 'connect_boards' ? { boardIds: targets.map((target) => target.id), allowMultiple: true } : undefined;
        const column = await save<CrmColumn>('POST', `/api/v1/boards/${found.id}/columns`, { title, type, ...(settings && { settings }) });
        return { board: found.name, title: column.title, type: column.type, key: column.key };
      }),
  );

  server.registerTool(
    'crm_add_labels',
    {
      title: 'Add CRM labels',
      description: 'Add labels to a status or dropdown column. Labels it already has are left as they are; none is renamed or removed.',
      inputSchema: {
        board: boardArg,
        column: z.string().min(1).describe('Column title or key.'),
        labels: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crm_add_labels', args, async (save, dryRun) => {
        const { board, column, labels } = args;
        const { board: found, columns } = await shapeOf(await findBoard(board));
        const target = findColumn(columns, column);
        if (typeof target === 'string') throw new Refusal(target);
        const saved = await save<CrmColumn>(
          'POST',
          `/api/v1/cells/boards/${found.id}/columns/${target.id}/labels`,
          { labels: labels.map((name) => ({ name })) },
        );
        const before = new Set((target.settings?.labels ?? []).map((label) => label.id));
        const after = saved.settings?.labels ?? [];
        return {
          board: found.name,
          column: target.title,
          added: after.filter((label) => !before.has(label.id)).map((label) => label.name),
          labels: after.map((label) => label.name).filter(Boolean),
        };
      }),
  );

  server.registerTool(
    'crm_add_group',
    {
      title: 'Add CRM group',
      description: 'Add a group (stage) to a board.',
      inputSchema: { board: boardArg, title: z.string().trim().min(1).max(255), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('crm_add_group', args, async (save, dryRun) => {
        const { board, title } = args;
        const { board: found, groups } = await shapeOf(await findBoard(board));
        if (groups.some((group) => group.title.trim().toLowerCase() === title.toLowerCase())) {
          throw new Refusal(`"${found.name}" already has a group called "${title}".`);
        }
        const group = await save<CrmGroup>('POST', `/api/v1/boards/${found.id}/groups`, { title });
        return { board: found.name, title: group.title, ...(!dryRun && { group_id: group.id }) };
      }),
  );
}

function ownValue(values: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(values, key) ? (values[key] ?? null) : null;
}

/** The same value with object keys in one order, so two equal changes compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, entry]) => [name, canonical(entry)]);
}

function refusalReply(error: unknown): ToolReply {
  if (error instanceof Refusal || error instanceof CrmApiError) return fail(error.message) as ToolReply;
  throw error;
}

/**
 * "Export everything" (T-26, compliance row LIFE-04): every business record of the organization
 * in the CRM as one ZIP of CSV files, so a customer can take the data out before the app leaves
 * the plan and while it is view only.
 *
 * Who: an org owner or admin in a browser session. They already see every board, private ones
 * included (`canSee` in `./access`), so the export shows them nothing they could not open. A person
 * who holds the permissions through a custom role but from whom the app hides a board is refused
 * (`seesEveryBoard`).
 * Tenancy: every query here filters on `ctx.orgId`.
 * Size (F-138): the ZIP is a stream. Items are written to the archive page by page as they are
 * read; updates and files are read in pages twice (ids and dates first, to keep time order, then
 * the rows) and written page by page; the small lists are written file by file. No file and no
 * archive sits in memory, so the answer is not held to the 4.5 MB a serverless function may send
 * as one buffer. Reading stops at a time and a size limit; README.txt, the last entry, says which
 * files are complete. A file that cannot be read is closed where it stands, logged and named there
 * too, and the rest is still written: once the first byte is sent, an error has no other way out.
 */
import 'server-only';
import { and, asc, eq, gt, inArray, isNotNull, isNull, not, sql, type SQL } from 'drizzle-orm';
import {
  automations,
  boardMembers,
  boards,
  commercialQuotes,
  dashboards,
  files,
  folders,
  groups,
  items,
  member,
  organization,
  team,
  teamMember,
  updates,
  user,
  workspaces,
} from '@/server/db/schema';
import { exportEnding } from '@kitstak/export-archive/readme';
import { streamFromSink, ZipStream, type ZipSink } from '@kitstak/export-archive/zip-stream';
import { mayReadPricing, type BridgeExecutor } from '@kitstak/ledger-bridge';
import {
  boardFileNames,
  centsText,
  csvHead,
  csvRows,
  exportZipName,
  isoCell,
  readmeText,
  type ReadmeFile,
  type ReadState,
} from '@/features/import-export/lib/export-everything';
import type { CsvCell } from '@/features/import-export/lib/csv';
import { cellText, projectItems, projectSubitems } from '@/features/import-export/lib/export-format';
import { ForbiddenError } from '@/server/http/errors';
import { logger } from '@/server/logger';
import { contextHasPermission, type Permission } from '@/server/rbac/permissions';
import { visibleBoardsPredicate } from './access';
import { listOrgUsers } from './boards';
import { type ServiceContext } from './context';
import { adminMay } from '../rbac/authorize';
import type { ItemDto, UserSummaryDto } from './contracts/dto';
import { loadLinkedNames } from './import-export-export';
import { hydrateItems, loadBoardColumns } from './item-reads';
import { toColumnDto, toGroupDto } from './mappers';

const ITEM_PAGE = 500;
const ROW_PAGE = 1_000;
/** Plain ZIP holds 4 GB per file and per archive: stop well before, for one file and for the whole. */
export const EXPORT_MAX_BYTES = 3_500_000_000;
/** The route may run for 300 seconds: stop reading at 240 so the archive always closes properly. */
export const EXPORT_MAX_MS = 240_000;

const encoder = new TextEncoder();

/** Every kind of record in the ZIP has a read permission; the caller must hold them all. */
const NEEDED: readonly Permission[] = [
  // Held by owners and admins only: the two that make this an administrator's download.
  'org:update',
  'audit:read',
  'data:export',
  'workspace:read',
  'board:read',
  'item:read',
  'update:read',
  'file:read',
  'automation:read',
  'dashboard:read',
  'member:read',
  'team:read',
];

/** Owners and admins only, signed in themselves. API tokens are refused. */
export function mayExportEverything(ctx: ServiceContext): boolean {
  if (ctx.userId === null || ctx.viaToken) return false;
  // The app shows closed workspaces, private dashboards and approved quotes to owners and admins
  // by CRM role (`adminMay`), never by a custom grant. Under Core roles a custom role can hold every
  // permission below without being one, so the role is asked for as well.
  if (!adminMay(ctx, 'crm.boards.read_all')) return false;
  return NEEDED.every((permission) => contextHasPermission(ctx, permission));
}

export interface EverythingZip {
  readonly fileName: string;
  /** The archive, produced while it is read. */
  readonly body: ReadableStream<Uint8Array>;
  readonly boardCount: number;
}

export interface ExportEverythingOptions {
  /** Tests pass short limits. */
  readonly maxMs?: number;
  readonly maxBytes?: number;
}

type Row = CsvCell[];

/**
 * Reads a table of the org in pages of `ROW_PAGE`, in id order. Stops between pages once `stop`
 * says so and answers false: rows are then known to be missing. Exported for its test.
 */
export async function eachPage<T extends { readonly id: string }>(
  load: (afterId: string | null) => Promise<T[]>,
  visit: (rows: readonly T[]) => void,
  stop: () => boolean = () => false,
): Promise<boolean> {
  let afterId: string | null = null;
  for (;;) {
    const rows = await load(afterId);
    if (rows.length === 0) return true;
    visit(rows);
    if (rows.length < ROW_PAGE) return true;
    if (stop()) return false;
    afterId = (rows[rows.length - 1] as T).id;
  }
}

/** The archive being written, with its limits and what README.txt will say of each file. */
interface Archive {
  readonly zip: ZipStream;
  readonly deadline: number;
  readonly maxBytes: number;
  readonly done: ReadmeFile[];
  /** Set once a limit is reached: nothing more is read from the database. */
  exhausted: boolean;
  /** Logs a file that could not be read. */
  readonly onFileError: (file: string, error: unknown) => void;
}

const pastLimit = (archive: Archive): boolean =>
  Date.now() > archive.deadline || archive.zip.bytesWritten > archive.maxBytes;

/**
 * Writes one CSV file: the header, then `pages` as they come. `pages` hands rows to `write` and
 * returns `cut` when it stopped at a limit with rows left. Once a limit is reached, every later
 * file is listed as not exported and nothing more is read. When `pages` throws, the file ends
 * there as `failed` and the next one goes on.
 */
async function writeCsv(
  archive: Archive,
  name: string,
  about: string,
  header: readonly string[] | (() => readonly string[]),
  pages: (write: (rows: readonly Row[]) => Promise<void>, over: () => boolean) => Promise<ReadState>,
  /** The rows are already read: write them even after a limit was reached. */
  inHand = false,
): Promise<{ readonly count: number; readonly state: ReadState | 'skipped' }> {
  if (archive.exhausted && !inHand) {
    archive.done.push({ name, about, rows: 0, state: 'skipped' });
    return { count: 0, state: 'skipped' };
  }
  let count = 0;
  let state = 'complete' as ReadState;
  const failure = await archive.zip.tryFile(name, async (push) => {
    let fileBytes = 0;
    let started = false;
    const send = async (text: string): Promise<void> => {
      const bytes = encoder.encode(text);
      fileBytes += bytes.length;
      await push(bytes);
    };
    const start = async (): Promise<void> => {
      if (started) return;
      started = true;
      await send(csvHead(typeof header === 'function' ? header() : header));
    };
    state = await pages(
      async (rows) => {
        await start();
        await send(csvRows(rows));
        count += rows.length;
      },
      () => pastLimit(archive) || fileBytes > archive.maxBytes,
    );
    // A file with no row still gets its header row.
    await start();
  });
  if (failure) {
    state = 'failed';
    archive.onFileError(name, failure.error);
  }
  archive.done.push({ name, about, rows: count, state });
  if (state === 'cut' || pastLimit(archive)) archive.exhausted = true;
  return { count, state };
}

/**
 * A short file, written in pieces of `ROW_PAGE` rows even after a limit was reached: its rows are
 * in hand, or `rows` reads them in one go. `state` says so when rows are known to be missing.
 */
async function writeRows(
  archive: Archive,
  name: string,
  about: string,
  header: readonly string[],
  rows: readonly Row[] | (() => Promise<readonly Row[]>),
  state: ReadState = 'complete',
): Promise<void> {
  await writeCsv(
    archive,
    name,
    about,
    header,
    async (write) => {
      const all = typeof rows === 'function' ? await rows() : rows;
      for (let at = 0; at < all.length; at += ROW_PAGE) await write(all.slice(at, at + ROW_PAGE));
      return state;
    },
    true,
  );
}

interface BoardExport {
  readonly itemCount: number;
  readonly subitemCount: number;
  /** The subitems file was written. */
  readonly hasSubitems: boolean;
  /** Items or subitems are missing because of an error. */
  readonly failed: boolean;
}

/** Reading a board stopped with an error before a subitem was seen, so whether it has any is not known. */
const unknownSubitems = (
  board: typeof boards.$inferSelect,
  names: { readonly items: string; readonly subitems: string },
): ReadmeFile => ({
  name: names.subitems,
  about: `Subitems of the board "${board.name}", if it has any`,
  rows: 0,
  state: 'failed',
});

/**
 * One board: its items (and subitems) with every column, formatted as the board export does. Each
 * page of items goes into the archive as it is read. The subitems of the board are held until its
 * items file is closed (an archive takes one file at a time) and written after it.
 */
async function exportBoardFiles(
  ctx: ServiceContext,
  archive: Archive,
  board: typeof boards.$inferSelect,
  names: { readonly items: string; readonly subitems: string },
  users: ReadonlyMap<string, UserSummaryDto>,
  teams: ReadonlyMap<string, string>,
  itemNames: Map<string, string>,
  columnRows: Awaited<ReturnType<typeof loadBoardColumns>>,
  groupRows: readonly (typeof groups.$inferSelect)[],
): Promise<BoardExport> {
  const itemColumnRows = columnRows.filter((column) => column.scope === 'item');
  const subColumnRows = columnRows.filter((column) => column.scope === 'subitem');
  const itemColumns = itemColumnRows.map(toColumnDto);
  const subColumns = subColumnRows.map(toColumnDto);
  const groupDtos = groupRows.map(toGroupDto);
  const archivedGroups = new Set(groupRows.filter((group) => group.archivedAt).map((group) => group.id));

  let header: string[] | null = null;
  let subHeader: string[] | null = null;
  const subRows: Row[] = [];
  const { count: itemCount, state } = await writeCsv(
    archive,
    names.items,
    `Items of the board "${board.name}"`,
    () => {
      if (header) return header;
      // An empty board still gets its header row, so its columns are not lost.
      const empty = projectItems(
        { columns: itemColumns, items: [], groups: groupDtos, ctx: { users } },
        board.itemTerminology,
      );
      return ['Item ID', ...empty.header, 'Archived', 'Created', 'Updated'];
    },
    async (write, over) => {
      let cursor: readonly [string, string, string] | null = null;
      for (;;) {
        const conditions: SQL[] = [
          eq(items.orgId, ctx.orgId),
          eq(items.boardId, board.id),
          isNull(items.parentItemId),
          isNull(items.deletedAt),
          isNull(groups.deletedAt),
        ];
        if (cursor) {
          conditions.push(
            sql`(${groups.position}, ${items.position}, ${items.id}) > (${cursor[0]}, ${cursor[1]}, ${cursor[2]}::uuid)`,
          );
        }
        const page = await ctx.db
          .select({ item: items, groupPosition: groups.position })
          .from(items)
          .innerJoin(groups, eq(groups.id, items.groupId))
          .where(and(...conditions))
          .orderBy(asc(groups.position), asc(items.position), asc(items.id))
          .limit(ITEM_PAGE);
        if (page.length === 0) break;
        const last = page[page.length - 1] as (typeof page)[number];
        cursor = [last.groupPosition, last.item.position, last.item.id];

        const parents = await hydrateItems(
          ctx,
          page.map((row) => row.item),
          itemColumnRows,
        );
        const parentIds = parents.map((item) => item.id);
        const subitemRows = await ctx.db
          .select()
          .from(items)
          .where(
            and(
              eq(items.orgId, ctx.orgId),
              eq(items.boardId, board.id),
              inArray(items.parentItemId, parentIds),
              isNull(items.deletedAt),
            ),
          )
          .orderBy(asc(items.parentItemId), asc(items.position), asc(items.id));
        const subitems = await hydrateItems(ctx, subitemRows, subColumnRows);
        const linkedNames = await loadLinkedNames(ctx, [...parents, ...subitems]);
        const exportCtx = { users, teams, linkedNames };

        const table = projectItems(
          { columns: itemColumns, items: parents, groups: groupDtos, ctx: exportCtx },
          board.itemTerminology,
        );
        header ??= ['Item ID', ...table.header, 'Archived', 'Created', 'Updated'];
        const rows: Row[] = parents.map((item: ItemDto, index) => {
          itemNames.set(item.id, item.name);
          return [
            item.id,
            ...(table.rows[index] ?? []).map((cell) => cellText(cell)),
            item.archivedAt || archivedGroups.has(item.groupId) ? 'Yes' : 'No',
            item.createdAt,
            item.updatedAt,
          ];
        });
        await write(rows);

        if (subitems.length) {
          const parentNames = new Map(parents.map((item) => [item.id, item.name]));
          const subTable = projectSubitems(subColumns, subitems, parentNames, exportCtx);
          subHeader ??= [
            'Subitem ID',
            'Parent item ID',
            ...subTable.header,
            'Archived',
            'Created',
            'Updated',
          ];
          subitems.forEach((item, index) => {
            itemNames.set(item.id, item.name);
            subRows.push([
              item.id,
              item.parentItemId ?? '',
              ...(subTable.rows[index] ?? []).map((cell) => cellText(cell)),
              item.archivedAt ? 'Yes' : 'No',
              item.createdAt,
              item.updatedAt,
            ]);
          });
        }
        if (page.length < ITEM_PAGE) break;
        if (over()) return 'cut';
      }
      return 'complete';
    },
  );

  const failed = state === 'failed';
  if (!subHeader) {
    if (failed) archive.done.push(unknownSubitems(board, names));
    return { itemCount, subitemCount: 0, hasSubitems: false, failed };
  }
  // The subitems read so far are in hand, so they are written even when the items were cut short
  // or could not all be read.
  await writeRows(
    archive,
    names.subitems,
    `Subitems of the board "${board.name}"`,
    subHeader,
    subRows,
    state === 'skipped' ? 'cut' : state,
  );
  return { itemCount, subitemCount: subRows.length, hasSubitems: true, failed };
}

/**
 * True when no board of the organization is hidden from the caller by the rule the app itself uses
 * (`visibleBoardsPredicate`). Under Core roles a custom role can hold every permission in `NEEDED`
 * while the person is not a CRM owner or admin, so private boards and closed workspaces stay hidden
 * from them in the app. The export must not show what the app hides.
 */
async function seesEveryBoard(ctx: ServiceContext): Promise<boolean> {
  const hidden = await ctx.db
    .select({ id: boards.id })
    .from(boards)
    .where(and(eq(boards.orgId, ctx.orgId), isNull(boards.deletedAt), not(visibleBoardsPredicate(ctx))))
    .limit(1);
  return hidden.length === 0;
}

/**
 * The access check and the short lists (people, workspaces, boards) are read before the first
 * byte, so a refusal is still a plain 403. Everything else is read while the archive is written.
 */
export async function exportEverything(
  ctx: ServiceContext,
  options: ExportEverythingOptions = {},
): Promise<EverythingZip> {
  if (!mayExportEverything(ctx) || !(await seesEveryBoard(ctx))) {
    throw new ForbiddenError('Only an owner or an admin of the CRM can export everything.');
  }
  const now = new Date();
  // The limit counts from here: what is read before the first byte takes time too.
  const deadline = now.getTime() + (options.maxMs ?? EXPORT_MAX_MS);
  const orgId = ctx.orgId;
  const [org] = await ctx.db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, orgId))
    .limit(1);

  const userList = await listOrgUsers(ctx);
  const users = new Map(userList.map((entry) => [entry.id, entry]));
  const userName = (id: string | null): string => (id ? (users.get(id)?.name ?? '') : '');
  const userEmail = (id: string | null): string => (id ? (users.get(id)?.email ?? '') : '');
  // Teams of this organization: a people cell can be assigned to a team as well as to a person.
  const teamRows = await ctx.db
    .select({ id: team.id, name: team.name, createdAt: team.createdAt })
    .from(team)
    .where(eq(team.organizationId, orgId))
    .orderBy(asc(team.name), asc(team.id));
  const teamNames = new Map(teamRows.map((row) => [row.id, row.name]));

  // Workspaces, folders and boards: the trash is left out, the archive is kept.
  const workspaceRows = await ctx.db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.orgId, orgId), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.position), asc(workspaces.id));
  const workspaceName = new Map(workspaceRows.map((row) => [row.id, row.name]));
  const folderRows = await ctx.db
    .select()
    .from(folders)
    .where(and(eq(folders.orgId, orgId), isNull(folders.deletedAt)))
    .orderBy(asc(folders.workspaceId), asc(folders.position), asc(folders.id));
  const liveFolders = folderRows.filter((row) => workspaceName.has(row.workspaceId));
  const folderName = new Map(liveFolders.map((row) => [row.id, row.name]));
  // In the order the sidebar shows them: by workspace, then by position inside it.
  const workspaceOrder = new Map(workspaceRows.map((row, index) => [row.id, index]));
  const boardRows = (
    await ctx.db
      .select()
      .from(boards)
      .where(and(eq(boards.orgId, orgId), isNull(boards.deletedAt)))
      .orderBy(asc(boards.position), asc(boards.id))
  )
    .filter((row) => workspaceOrder.has(row.workspaceId))
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        (workspaceOrder.get(a.row.workspaceId) ?? 0) - (workspaceOrder.get(b.row.workspaceId) ?? 0) ||
        a.index - b.index,
    )
    .map((entry) => entry.row);
  const boardName = new Map(boardRows.map((row) => [row.id, row.name]));

  const writeArchive = async (sink: ZipSink): Promise<void> => {
    const archive: Archive = {
      zip: new ZipStream(sink, now),
      deadline,
      maxBytes: options.maxBytes ?? EXPORT_MAX_BYTES,
      done: [],
      exhausted: false,
      onFileError: (file, error) =>
        logger.error('export.everything_file_failed', { orgId, userId: ctx.userId, file, error }),
    };

    // The short lists first: they need no item, and they are whole even when a limit cuts the rest.
    // Each is read when its file is written, so one that cannot be read costs only that file.
    // People: names, emails and roles only.
    const readMembers = () =>
      ctx.db
        .select({ name: user.name, email: user.email, role: member.role, createdAt: member.createdAt })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, orgId))
        .orderBy(asc(user.name), asc(user.email));
    const readTeamMembers = () =>
      ctx.db
        .select({ teamId: team.id, team: team.name, name: user.name, email: user.email })
        .from(teamMember)
        .innerJoin(team, eq(team.id, teamMember.teamId))
        .innerJoin(user, eq(user.id, teamMember.userId))
        .where(eq(team.organizationId, orgId))
        .orderBy(asc(team.name), asc(user.name), asc(user.email));
    const readBoardMembers = async () =>
      (
        await ctx.db
          .select({
            boardId: boardMembers.boardId,
            name: user.name,
            email: user.email,
            role: boardMembers.role,
          })
          .from(boardMembers)
          .innerJoin(user, eq(user.id, boardMembers.userId))
          .where(eq(boardMembers.orgId, orgId))
          .orderBy(asc(boardMembers.boardId), asc(user.name), asc(user.email))
      ).filter((row) => boardName.has(row.boardId));

    const readAutomations = async () =>
      (
        await ctx.db
          .select({
            boardId: automations.boardId,
            name: automations.name,
            description: automations.description,
            trigger: automations.trigger,
            actions: automations.actions,
            enabled: automations.enabled,
            runCount: automations.runCount,
            lastRunAt: automations.lastRunAt,
            createdAt: automations.createdAt,
          })
          .from(automations)
          .where(and(eq(automations.orgId, orgId), isNull(automations.deletedAt)))
          .orderBy(asc(automations.boardId), asc(automations.createdAt), asc(automations.id))
      ).filter((row) => boardName.has(row.boardId));
    const readDashboards = async () =>
      (
        await ctx.db
          .select({
            name: dashboards.name,
            description: dashboards.description,
            workspaceId: dashboards.workspaceId,
            createdBy: dashboards.createdBy,
            createdAt: dashboards.createdAt,
          })
          .from(dashboards)
          .where(and(eq(dashboards.orgId, orgId), isNull(dashboards.deletedAt)))
          .orderBy(asc(dashboards.position), asc(dashboards.id))
      ).filter((row) => !row.workspaceId || workspaceName.has(row.workspaceId));

    await writeRows(
      archive,
      'workspaces.csv',
      'Workspaces',
      ['Workspace', 'Description', 'Kind', 'Created by', 'Created'],
      workspaceRows.map((row) => [
        row.name,
        row.description ?? '',
        row.kind,
        userName(row.createdBy),
        isoCell(row.createdAt),
      ]),
    );
    await writeRows(
      archive,
      'folders.csv',
      'Folders inside workspaces',
      ['Workspace', 'Folder', 'Parent folder', 'Created'],
      liveFolders.map((row) => [
        workspaceName.get(row.workspaceId) ?? '',
        row.name,
        row.parentId ? (folderName.get(row.parentId) ?? '') : '',
        isoCell(row.createdAt),
      ]),
    );
    await writeRows(
      archive,
      'automations.csv',
      'Automations: names, triggers and action types',
      ['Board', 'Automation', 'Description', 'On', 'Trigger', 'Actions', 'Runs', 'Last run', 'Created'],
      async () =>
        (await readAutomations()).map((row) => [
          boardName.get(row.boardId) ?? '',
          row.name,
          row.description ?? '',
          row.enabled ? 'Yes' : 'No',
          row.trigger?.type ?? '',
          (row.actions ?? []).map((action) => action.type).join(', '),
          row.runCount,
          isoCell(row.lastRunAt),
          isoCell(row.createdAt),
        ]),
    );
    await writeRows(
      archive,
      'dashboards.csv',
      'Dashboards',
      ['Dashboard', 'Description', 'Workspace', 'Created by', 'Created'],
      async () =>
        (await readDashboards()).map((row) => [
          row.name,
          row.description ?? '',
          row.workspaceId ? (workspaceName.get(row.workspaceId) ?? '') : '',
          userName(row.createdBy),
          isoCell(row.createdAt),
        ]),
    );
    await writeRows(
      archive,
      'members.csv',
      'People of the organization',
      ['Name', 'Email', 'Role', 'Joined'],
      async () => (await readMembers()).map((row) => [row.name, row.email, row.role, isoCell(row.createdAt)]),
    );
    await writeRows(archive, 'teams.csv', 'Teams', ['Team', 'Members', 'Created'], async () => {
      const teamSize = new Map<string, number>();
      for (const row of await readTeamMembers())
        teamSize.set(row.teamId, (teamSize.get(row.teamId) ?? 0) + 1);
      return teamRows.map((row) => [row.name, teamSize.get(row.id) ?? 0, isoCell(row.createdAt)]);
    });
    await writeRows(archive, 'team_members.csv', 'Who is on each team', ['Team', 'Name', 'Email'], async () =>
      (await readTeamMembers()).map((row) => [row.team, row.name, row.email]),
    );
    await writeRows(
      archive,
      'board_members.csv',
      'Who each board is shared with',
      ['Board', 'Name', 'Email', 'Board role'],
      async () =>
        (await readBoardMembers()).map((row) => [
          boardName.get(row.boardId) ?? '',
          row.name,
          row.email,
          row.role,
        ]),
    );

    // The boards, one after the other, each written while it is read.
    const boardIndex: Row[] = [];
    const columnIndex: Row[] = [];
    const groupIndex: Row[] = [];
    const itemNames = new Map<string, string>();
    // Updates, files and quotes are matched to the items that were read. Once a board could not be
    // read, rows of its items cannot be told from rows of the trash, so those files are not whole.
    let itemsMissing = false;
    let setupMissing = false;
    for (const [index, board] of boardRows.entries()) {
      const names = boardFileNames(index, board.name);
      if (archive.exhausted) {
        archive.done.push({
          name: names.items,
          about: `Items of the board "${board.name}"`,
          rows: 0,
          state: 'skipped',
        });
        continue;
      }
      let columnRows: Awaited<ReturnType<typeof loadBoardColumns>> = [];
      let groupRows: (typeof groups.$inferSelect)[] = [];
      let result: BoardExport | null = null;
      try {
        columnRows = await loadBoardColumns(ctx, board.id);
        groupRows = await ctx.db
          .select()
          .from(groups)
          .where(and(eq(groups.orgId, orgId), eq(groups.boardId, board.id), isNull(groups.deletedAt)))
          .orderBy(asc(groups.position), asc(groups.id));
      } catch (error) {
        // Nothing of the board is in the archive yet: name its file and go on with the next board.
        archive.onFileError(names.items, error);
        archive.done.push({
          name: names.items,
          about: `Items of the board "${board.name}"`,
          rows: 0,
          state: 'failed',
        });
        archive.done.push(unknownSubitems(board, names));
        setupMissing = true;
        // The failed read took time too, for example until it timed out.
        if (pastLimit(archive)) archive.exhausted = true;
        result = { itemCount: 0, subitemCount: 0, hasSubitems: false, failed: true };
      }
      const inArchive = result === null;
      result ??= await exportBoardFiles(
        ctx,
        archive,
        board,
        names,
        users,
        teamNames,
        itemNames,
        columnRows,
        groupRows,
      );
      if (result.failed) itemsMissing = true;
      boardIndex.push([
        inArchive ? names.items : '',
        result.hasSubitems ? names.subitems : '',
        board.id,
        board.name,
        board.kind,
        workspaceName.get(board.workspaceId) ?? '',
        board.folderId ? (folderName.get(board.folderId) ?? '') : '',
        board.privacy,
        board.description ?? '',
        board.archivedAt ? 'Yes' : 'No',
        result.itemCount,
        result.subitemCount,
        userName(board.createdBy),
        isoCell(board.createdAt),
      ]);
      for (const column of columnRows) {
        columnIndex.push([
          board.name,
          column.title,
          column.type,
          column.scope,
          column.description ?? '',
          column.required ? 'Yes' : 'No',
          column.hidden ? 'Yes' : 'No',
        ]);
      }
      for (const group of groupRows) {
        groupIndex.push([board.name, group.title, group.archivedAt ? 'Yes' : 'No']);
      }
    }
    // The index of the boards that were read is in hand. It is cut short when boards were not read.
    const boardsState: ReadState = boardIndex.length === boardRows.length ? 'complete' : 'cut';
    const setupState: ReadState = setupMissing ? 'failed' : boardsState;
    /** A file matched to the items, once it was read to its end. */
    const itemsState = (): ReadState => (itemsMissing ? 'failed' : 'complete');
    await writeRows(
      archive,
      'boards.csv',
      'Index of the boards and their files',
      [
        'File',
        'Subitems file',
        'Board ID',
        'Board',
        'Kind',
        'Workspace',
        'Folder',
        'Privacy',
        'Description',
        'Archived',
        'Items',
        'Subitems',
        'Created by',
        'Created',
      ],
      boardIndex,
      itemsMissing ? 'failed' : boardsState,
    );
    await writeRows(
      archive,
      'columns.csv',
      'Columns of every board',
      ['Board', 'Column', 'Type', 'For', 'Description', 'Required', 'Hidden'],
      columnIndex,
      setupState,
    );
    await writeRows(
      archive,
      'groups.csv',
      'Groups of every board',
      ['Board', 'Group', 'Archived'],
      groupIndex,
      setupState,
    );

    // Updates (comments and replies) of the exported items, in time order. The ids and dates are
    // read first, in pages by id; the rows are then read and written a page at a time.
    const updateIds = new Set<string>();
    const updatesFile = await writeCsv(
      archive,
      'updates.csv',
      'Updates and replies on items',
      [
        'Update ID',
        'Board',
        'Item ID',
        'Item',
        'Reply to update ID',
        'Author',
        'Author email',
        'Text',
        'Pinned',
        'Created',
        'Edited',
      ],
      async (write, over) => {
        const keys: { readonly id: string; readonly at: string }[] = [];
        const idsWhole = await eachPage(
          (afterId) =>
            ctx.db
              .select({ id: updates.id, itemId: updates.itemId, createdAt: updates.createdAt })
              .from(updates)
              .where(
                and(
                  eq(updates.orgId, orgId),
                  isNull(updates.deletedAt),
                  afterId ? gt(updates.id, afterId) : undefined,
                ),
              )
              .orderBy(asc(updates.id))
              .limit(ROW_PAGE),
          (rows) => {
            for (const row of rows) {
              if (!itemNames.has(row.itemId)) continue;
              updateIds.add(row.id);
              keys.push({ id: row.id, at: isoCell(row.createdAt) });
            }
          },
          over,
        );
        // A limit was reached while the ids were read: the file says so, with no rows.
        if (!idsWhole) return 'cut';
        // Rows are read in id order; the file reads better in time order.
        keys.sort((a, b) => a.at.localeCompare(b.at));
        for (let at = 0; at < keys.length; at += ROW_PAGE) {
          const ids = keys.slice(at, at + ROW_PAGE).map((key) => key.id);
          const found = new Map(
            (
              await ctx.db
                .select({
                  id: updates.id,
                  boardId: updates.boardId,
                  itemId: updates.itemId,
                  authorId: updates.authorId,
                  parentUpdateId: updates.parentUpdateId,
                  bodyText: updates.bodyText,
                  pinned: updates.pinned,
                  editedAt: updates.editedAt,
                  createdAt: updates.createdAt,
                })
                .from(updates)
                .where(and(eq(updates.orgId, orgId), isNull(updates.deletedAt), inArray(updates.id, ids)))
            ).map((row) => [row.id, row]),
          );
          const rows: Row[] = [];
          for (const id of ids) {
            const row = found.get(id);
            // Moved to the trash since its id was read.
            if (!row) continue;
            rows.push([
              row.id,
              boardName.get(row.boardId) ?? '',
              row.itemId,
              itemNames.get(row.itemId) ?? '',
              row.parentUpdateId ?? '',
              userName(row.authorId),
              userEmail(row.authorId),
              row.bodyText,
              row.pinned ? 'Yes' : 'No',
              isoCell(row.createdAt),
              isoCell(row.editedAt),
            ]);
          }
          await write(rows);
          if (at + ROW_PAGE < keys.length && over()) return 'cut';
        }
        return itemsState();
      },
    );

    // File metadata only: the binaries stay in storage, and the storage key is not exported.
    await writeCsv(
      archive,
      'files.csv',
      'Uploaded files: names and sizes, not the content',
      [
        'File ID',
        'Name',
        'Type',
        'Size (bytes)',
        'Board',
        'Item ID',
        'Item',
        'Update ID',
        'Column',
        'Uploaded by',
        'Uploaded',
      ],
      async (write, over) => {
        const keys: { readonly id: string; readonly at: string }[] = [];
        const idsWhole = await eachPage(
          (afterId) =>
            ctx.db
              .select({
                id: files.id,
                boardId: files.boardId,
                itemId: files.itemId,
                updateId: files.updateId,
                createdAt: files.createdAt,
              })
              .from(files)
              .where(
                and(
                  eq(files.orgId, orgId),
                  isNull(files.deletedAt),
                  afterId ? gt(files.id, afterId) : undefined,
                ),
              )
              .orderBy(asc(files.id))
              .limit(ROW_PAGE),
          (rows) => {
            for (const row of rows) {
              // A file of something in the trash goes with it.
              if (row.itemId && !itemNames.has(row.itemId)) continue;
              if (row.boardId && !boardName.has(row.boardId)) continue;
              if (row.updateId && !updateIds.has(row.updateId)) continue;
              keys.push({ id: row.id, at: isoCell(row.createdAt) });
            }
          },
          over,
        );
        if (!idsWhole) return 'cut';
        keys.sort((a, b) => a.at.localeCompare(b.at));
        for (let at = 0; at < keys.length; at += ROW_PAGE) {
          const ids = keys.slice(at, at + ROW_PAGE).map((key) => key.id);
          const found = new Map(
            (
              await ctx.db
                .select({
                  id: files.id,
                  boardId: files.boardId,
                  itemId: files.itemId,
                  updateId: files.updateId,
                  columnKey: files.columnKey,
                  uploadedBy: files.uploadedBy,
                  name: files.name,
                  mime: files.mime,
                  size: files.size,
                  createdAt: files.createdAt,
                })
                .from(files)
                .where(and(eq(files.orgId, orgId), isNull(files.deletedAt), inArray(files.id, ids)))
            ).map((row) => [row.id, row]),
          );
          const rows: Row[] = [];
          for (const id of ids) {
            const row = found.get(id);
            if (!row) continue;
            rows.push([
              row.id,
              row.name,
              row.mime,
              row.size,
              row.boardId ? (boardName.get(row.boardId) ?? '') : '',
              row.itemId ?? '',
              row.itemId ? (itemNames.get(row.itemId) ?? '') : '',
              row.updateId ?? '',
              row.columnKey ?? '',
              userName(row.uploadedBy),
              isoCell(row.createdAt),
            ]);
          }
          await write(rows);
          if (at + ROW_PAGE < keys.length && over()) return 'cut';
        }
        // A file of an update that was not read is left out as well.
        return updatesFile.state === 'failed' ? 'failed' : itemsState();
      },
    );

    await writeCsv(
      archive,
      'quotes.csv',
      'Approved quotes on deals',
      [
        'Quote ID',
        'Title',
        'Deal ID',
        'Deal',
        'Customer ID',
        'Total',
        'Currency',
        'Approved by',
        'Approved',
        'Customer',
      ],
      async (write) => {
        // A quote of a deal in the trash goes with it.
        const quoteRows = (
          await ctx.db
            .select()
            .from(commercialQuotes)
            .where(eq(commercialQuotes.orgId, orgId))
            .orderBy(asc(commercialQuotes.approvedAt), asc(commercialQuotes.id))
        ).filter((row) => itemNames.has(row.dealId));
        await write(
          quoteRows.map((row) => [
            row.id,
            row.title,
            row.dealId,
            itemNames.get(row.dealId) ?? '',
            row.customerId,
            centsText(row.totalCents),
            row.currency,
            userName(row.approvedBy),
            isoCell(row.approvedAt),
            row.customerName ?? '',
          ]),
        );
        return itemsState();
      },
    );

    // Line prices come from Ledger. A person without its money right gets an empty list.
    await writeCsv(
      archive,
      'quote_lines.csv',
      'Lines of approved quotes priced with a Ledger estimate, for people who may see money in Ledger',
      ['Quote ID', 'Line', 'Description', 'Quantity', 'Unit price', 'Amount', 'Tax'],
      async (write) => {
        const priced = (
          await ctx.db
            .select({
              id: commercialQuotes.id,
              dealId: commercialQuotes.dealId,
              lines: commercialQuotes.lines,
            })
            .from(commercialQuotes)
            .where(and(eq(commercialQuotes.orgId, orgId), isNotNull(commercialQuotes.lines)))
            .orderBy(asc(commercialQuotes.approvedAt), asc(commercialQuotes.id))
        ).filter((row) => itemNames.has(row.dealId));
        const allowed =
          priced.length > 0 &&
          (await mayReadPricing(ctx.db as unknown as BridgeExecutor, { orgId, userId: ctx.userId! }));
        await write(
          (allowed ? priced : []).flatMap((row) =>
            (row.lines ?? []).map((line, at) => [
              row.id,
              at + 1,
              line.description,
              line.quantity,
              line.unitPrice,
              centsText(BigInt(line.amountCents)),
              centsText(BigInt(line.taxCents)),
            ]),
          ),
        );
        return itemsState();
      },
    );

    // The last entry, because it reports how the reading went.
    await archive.zip.text(
      'README.txt',
      readmeText({ orgName: org?.name ?? '', exportedAt: now, files: archive.done }),
    );
    const ending = exportEnding(archive.done);
    await archive.zip.end(ending);
    logger.info('export.everything', {
      orgId,
      userId: ctx.userId,
      files: archive.done.filter((file) => file.state !== 'skipped').length + 1,
      rows: archive.done.reduce((sum, file) => sum + file.rows, 0),
      complete: ending === 'complete',
      ending,
      bytes: archive.zip.bytesWritten,
    });
  };

  // Started here, inside the request: every later read of the stream keeps the request's org.
  const body = streamFromSink(async (sink) => {
    try {
      await writeArchive(sink);
    } catch (error) {
      logger.error('export.everything_stopped', { orgId, userId: ctx.userId, error });
      throw error;
    }
  });
  return { fileName: exportZipName(now), body, boardCount: boardRows.length };
}

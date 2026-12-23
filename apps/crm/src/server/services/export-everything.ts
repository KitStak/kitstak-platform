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
 * Size: items, updates and files are read in pages; the ZIP itself is built in memory.
 */
import 'server-only';
import { and, asc, eq, gt, inArray, isNull, not, sql, type SQL } from 'drizzle-orm';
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
import {
  boardFileNames,
  centsText,
  csvFile,
  exportZipName,
  isoCell,
  readmeText,
  type EverythingFile,
} from '@/features/import-export/lib/export-everything';
import type { CsvCell } from '@/features/import-export/lib/csv';
import { cellText, projectItems, projectSubitems } from '@/features/import-export/lib/export-format';
import { zipStore } from '@/features/import-export/lib/xlsx-writer';
import { ForbiddenError } from '@/server/http/errors';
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
  readonly body: Uint8Array;
  readonly fileCount: number;
  readonly rowCount: number;
  readonly boardCount: number;
}

type Row = CsvCell[];

/** Reads a table of the org in pages of `ROW_PAGE`, in id order. */
async function eachPage<T extends { readonly id: string }>(
  load: (afterId: string | null) => Promise<T[]>,
  visit: (rows: readonly T[]) => void,
): Promise<void> {
  let afterId: string | null = null;
  for (;;) {
    const rows = await load(afterId);
    if (rows.length === 0) return;
    visit(rows);
    if (rows.length < ROW_PAGE) return;
    afterId = (rows[rows.length - 1] as T).id;
  }
}

interface BoardExport {
  readonly files: EverythingFile[];
  readonly itemCount: number;
  readonly subitemCount: number;
}

/** One board: its items (and subitems) with every column, formatted as the board export does. */
async function exportBoardFiles(
  ctx: ServiceContext,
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
  const rows: Row[] = [];
  const subRows: Row[] = [];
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
    parents.forEach((item: ItemDto, index) => {
      itemNames.set(item.id, item.name);
      rows.push([
        item.id,
        ...(table.rows[index] ?? []).map((cell) => cellText(cell)),
        item.archivedAt || archivedGroups.has(item.groupId) ? 'Yes' : 'No',
        item.createdAt,
        item.updatedAt,
      ]);
    });

    if (subitems.length) {
      const parentNames = new Map(parents.map((item) => [item.id, item.name]));
      const subTable = projectSubitems(subColumns, subitems, parentNames, exportCtx);
      subHeader ??= ['Subitem ID', 'Parent item ID', ...subTable.header, 'Archived', 'Created', 'Updated'];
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
  }

  if (!header) {
    // An empty board still gets its header row, so its columns are not lost.
    const empty = projectItems(
      { columns: itemColumns, items: [], groups: groupDtos, ctx: { users } },
      board.itemTerminology,
    );
    header = ['Item ID', ...empty.header, 'Archived', 'Created', 'Updated'];
  }
  const out = [csvFile(names.items, `Items of the board "${board.name}"`, header, rows)];
  if (subHeader) {
    out.push(csvFile(names.subitems, `Subitems of the board "${board.name}"`, subHeader, subRows));
  }
  return { files: out, itemCount: rows.length, subitemCount: subRows.length };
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

export async function exportEverything(ctx: ServiceContext): Promise<EverythingZip> {
  if (!mayExportEverything(ctx) || !(await seesEveryBoard(ctx))) {
    throw new ForbiddenError('Only an owner or an admin of the CRM can export everything.');
  }
  const now = new Date();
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

  const boardFiles: EverythingFile[] = [];
  const boardIndex: Row[] = [];
  const columnIndex: Row[] = [];
  const groupIndex: Row[] = [];
  const itemNames = new Map<string, string>();
  for (const [index, board] of boardRows.entries()) {
    const names = boardFileNames(index, board.name);
    const columnRows = await loadBoardColumns(ctx, board.id);
    const groupRows = await ctx.db
      .select()
      .from(groups)
      .where(and(eq(groups.orgId, orgId), eq(groups.boardId, board.id), isNull(groups.deletedAt)))
      .orderBy(asc(groups.position), asc(groups.id));
    const result = await exportBoardFiles(
      ctx,
      board,
      names,
      users,
      teamNames,
      itemNames,
      columnRows,
      groupRows,
    );
    boardFiles.push(...result.files);
    boardIndex.push([
      names.items,
      result.subitemCount ? names.subitems : '',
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

  // Updates (comments and replies) of the exported items.
  const updateRows: Row[] = [];
  const updateIds = new Set<string>();
  await eachPage(
    (afterId) =>
      ctx.db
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
        updateRows.push([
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
    },
  );
  // Rows are read in id order; the file reads better in time order.
  updateRows.sort((a, b) => String(a[9]).localeCompare(String(b[9])));

  // File metadata only: the binaries stay in storage, and the storage key is not exported.
  const fileRows: Row[] = [];
  await eachPage(
    (afterId) =>
      ctx.db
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
        .where(
          and(eq(files.orgId, orgId), isNull(files.deletedAt), afterId ? gt(files.id, afterId) : undefined),
        )
        .orderBy(asc(files.id))
        .limit(ROW_PAGE),
    (rows) => {
      for (const row of rows) {
        // A file of something in the trash goes with it.
        if (row.itemId && !itemNames.has(row.itemId)) continue;
        if (row.boardId && !boardName.has(row.boardId)) continue;
        if (row.updateId && !updateIds.has(row.updateId)) continue;
        fileRows.push([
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
    },
  );
  fileRows.sort((a, b) => String(a[10]).localeCompare(String(b[10])));

  // People: names, emails and roles only.
  const memberRows = await ctx.db
    .select({ name: user.name, email: user.email, role: member.role, createdAt: member.createdAt })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, orgId))
    .orderBy(asc(user.name), asc(user.email));
  const teamMemberRows = await ctx.db
    .select({ teamId: team.id, team: team.name, name: user.name, email: user.email })
    .from(teamMember)
    .innerJoin(team, eq(team.id, teamMember.teamId))
    .innerJoin(user, eq(user.id, teamMember.userId))
    .where(eq(team.organizationId, orgId))
    .orderBy(asc(team.name), asc(user.name), asc(user.email));
  const teamSize = new Map<string, number>();
  for (const row of teamMemberRows) teamSize.set(row.teamId, (teamSize.get(row.teamId) ?? 0) + 1);
  const boardMemberRows = (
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

  // A quote of a deal in the trash goes with it.
  const quoteRows = (
    await ctx.db
      .select()
      .from(commercialQuotes)
      .where(eq(commercialQuotes.orgId, orgId))
      .orderBy(asc(commercialQuotes.approvedAt), asc(commercialQuotes.id))
  ).filter((row) => itemNames.has(row.dealId));
  const automationRows = (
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
  const dashboardRows = (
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

  const dataFiles: EverythingFile[] = [
    csvFile(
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
    ),
    csvFile(
      'folders.csv',
      'Folders inside workspaces',
      ['Workspace', 'Folder', 'Parent folder', 'Created'],
      liveFolders.map((row) => [
        workspaceName.get(row.workspaceId) ?? '',
        row.name,
        row.parentId ? (folderName.get(row.parentId) ?? '') : '',
        isoCell(row.createdAt),
      ]),
    ),
    csvFile(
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
    ),
    csvFile(
      'columns.csv',
      'Columns of every board',
      ['Board', 'Column', 'Type', 'For', 'Description', 'Required', 'Hidden'],
      columnIndex,
    ),
    csvFile('groups.csv', 'Groups of every board', ['Board', 'Group', 'Archived'], groupIndex),
    csvFile(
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
      updateRows,
    ),
    csvFile(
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
      fileRows,
    ),
    csvFile(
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
    ),
    csvFile(
      'automations.csv',
      'Automations: names, triggers and action types',
      ['Board', 'Automation', 'Description', 'On', 'Trigger', 'Actions', 'Runs', 'Last run', 'Created'],
      automationRows.map((row) => [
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
    ),
    csvFile(
      'dashboards.csv',
      'Dashboards',
      ['Dashboard', 'Description', 'Workspace', 'Created by', 'Created'],
      dashboardRows.map((row) => [
        row.name,
        row.description ?? '',
        row.workspaceId ? (workspaceName.get(row.workspaceId) ?? '') : '',
        userName(row.createdBy),
        isoCell(row.createdAt),
      ]),
    ),
    csvFile(
      'members.csv',
      'People of the organization',
      ['Name', 'Email', 'Role', 'Joined'],
      memberRows.map((row) => [row.name, row.email, row.role, isoCell(row.createdAt)]),
    ),
    csvFile(
      'teams.csv',
      'Teams',
      ['Team', 'Members', 'Created'],
      teamRows.map((row) => [row.name, teamSize.get(row.id) ?? 0, isoCell(row.createdAt)]),
    ),
    csvFile(
      'team_members.csv',
      'Who is on each team',
      ['Team', 'Name', 'Email'],
      teamMemberRows.map((row) => [row.team, row.name, row.email]),
    ),
    csvFile(
      'board_members.csv',
      'Who each board is shared with',
      ['Board', 'Name', 'Email', 'Board role'],
      boardMemberRows.map((row) => [boardName.get(row.boardId) ?? '', row.name, row.email, row.role]),
    ),
  ];

  const all = [...dataFiles, ...boardFiles];
  const readme: EverythingFile = {
    name: 'README.txt',
    about: 'This file',
    rows: 0,
    data: new TextEncoder().encode(readmeText({ orgName: org?.name ?? '', exportedAt: now, files: all })),
  };
  const entries = [readme, ...all];
  return {
    fileName: exportZipName(now),
    body: zipStore(entries.map((file) => ({ name: file.name, data: file.data }))),
    fileCount: entries.length,
    rowCount: all.reduce((sum, file) => sum + file.rows, 0),
    boardCount: boardRows.length,
  };
}

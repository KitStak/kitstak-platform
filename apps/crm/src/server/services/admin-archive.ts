/**
 * Archive: archived boards, groups and items, and restoring them. Archived things are hidden from
 * boards, search and home but kept as they were; this is the one place that lists them.
 *
 * Visibility follows board access (`visibleBoardsPredicate`). A group or item shows only while its
 * board is live (an archived board stands for everything in it), and an item only while its group
 * is live. Restoring a board needs board ownership; restoring a group or item needs edit access.
 */
import 'server-only';
import { and, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { boards, groups, items, user, workspaces } from '@/server/db/schema';
import { NotFoundError } from '@/server/http/errors';
import { contextHasPermission } from '@/server/rbac/permissions';
import { visibleBoardsPredicate } from './access';
import type { ArchiveEntryDto, TrashEntriesInput, TrashResultDto, TrashType } from './admin-contracts';
import { boardRoleSql, canEditBoard, deleters, person, runEach } from './admin-trash';
import { changeBoardLifecycle } from './boards';
import { type ServiceContext } from './context';
import { adminMay } from '../rbac/authorize';
import { setGroupArchived } from './groups';
import { changeItemLifecycle } from './items';

const LIST_LIMIT = 500;

/** True when the caller owns the board (or is an org admin): the rule for unarchiving a board. */
function ownsBoard(ctx: ServiceContext, createdBy: string | null, boardRole: string | null): boolean {
  return (
    adminMay(ctx, 'crm.boards.read_all') ||
    ctx.userId === null ||
    createdBy === ctx.userId ||
    boardRole === 'owner'
  );
}

async function listArchivedBoards(ctx: ServiceContext): Promise<ArchiveEntryDto[]> {
  const rows = await ctx.db
    .select({
      id: boards.id,
      name: boards.name,
      archivedAt: boards.archivedAt,
      createdBy: boards.createdBy,
      boardRole: boardRoleSql(ctx),
      workspaceName: workspaces.name,
      itemCount: sql<number>`(select count(*)::int from ${items} i where i.board_id = ${boards.id} and i.deleted_at is null and i.archived_at is null and i.parent_item_id is null)`,
    })
    .from(boards)
    .leftJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(and(visibleBoardsPredicate(ctx), isNotNull(boards.archivedAt)))
    .orderBy(desc(boards.archivedAt))
    .limit(LIST_LIMIT);
  const who = await deleters(
    ctx,
    rows.map((row) => row.id),
    'board.archived',
  );
  return rows.map((row) => {
    const by = who.find((entry) => entry.boardId === row.id);
    return {
      type: 'board' as const,
      id: row.id,
      name: row.name,
      boardId: row.id,
      boardName: row.name,
      groupName: null,
      workspaceName: row.workspaceName,
      itemCount: Number(row.itemCount),
      archivedAt: (row.archivedAt as Date).toISOString(),
      archivedBy: by ? person(by.id, by.name) : null,
      canRestore: contextHasPermission(ctx, 'board:write') && ownsBoard(ctx, row.createdBy, row.boardRole),
    };
  });
}

async function listArchivedGroups(ctx: ServiceContext): Promise<ArchiveEntryDto[]> {
  const rows = await ctx.db
    .select({
      id: groups.id,
      name: groups.title,
      archivedAt: groups.archivedAt,
      boardId: boards.id,
      boardName: boards.name,
      boardRole: boardRoleSql(ctx),
      workspaceName: workspaces.name,
      itemCount: sql<number>`(select count(*)::int from ${items} i where i.group_id = ${groups.id} and i.deleted_at is null and i.parent_item_id is null)`,
    })
    .from(groups)
    .innerJoin(boards, eq(boards.id, groups.boardId))
    .leftJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(
      and(
        eq(groups.orgId, ctx.orgId),
        isNotNull(groups.archivedAt),
        isNull(groups.deletedAt),
        isNull(boards.archivedAt),
        visibleBoardsPredicate(ctx),
      ),
    )
    .orderBy(desc(groups.archivedAt))
    .limit(LIST_LIMIT);
  return rows.map((row) => ({
    type: 'group' as const,
    id: row.id,
    name: row.name,
    boardId: row.boardId,
    boardName: row.boardName,
    groupName: row.name,
    workspaceName: row.workspaceName,
    itemCount: Number(row.itemCount),
    archivedAt: (row.archivedAt as Date).toISOString(),
    archivedBy: null,
    canRestore: contextHasPermission(ctx, 'board:write') && canEditBoard(ctx, row.boardRole),
  }));
}

async function listArchivedItems(ctx: ServiceContext): Promise<ArchiveEntryDto[]> {
  const conditions: SQL[] = [
    eq(items.orgId, ctx.orgId),
    isNotNull(items.archivedAt),
    isNull(items.deletedAt),
    isNull(items.parentItemId),
    isNull(groups.archivedAt),
    isNull(groups.deletedAt),
    isNull(boards.archivedAt),
    visibleBoardsPredicate(ctx),
  ];
  const rows = await ctx.db
    .select({
      id: items.id,
      name: items.name,
      archivedAt: items.archivedAt,
      boardId: boards.id,
      boardName: boards.name,
      boardRole: boardRoleSql(ctx),
      groupName: groups.title,
      workspaceName: workspaces.name,
      byId: user.id,
      byName: user.name,
    })
    .from(items)
    .innerJoin(boards, eq(boards.id, items.boardId))
    .innerJoin(groups, eq(groups.id, items.groupId))
    .leftJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .leftJoin(user, eq(user.id, items.updatedBy))
    .where(and(...conditions))
    .orderBy(desc(items.archivedAt))
    .limit(LIST_LIMIT);
  return rows.map((row) => ({
    type: 'item' as const,
    id: row.id,
    name: row.name,
    boardId: row.boardId,
    boardName: row.boardName,
    groupName: row.groupName,
    workspaceName: row.workspaceName,
    itemCount: null,
    archivedAt: (row.archivedAt as Date).toISOString(),
    archivedBy: person(row.byId, row.byName),
    canRestore: canEditBoard(ctx, row.boardRole),
  }));
}

/** Everything archived that the caller can see, newest first. */
export async function listArchive(ctx: ServiceContext): Promise<ArchiveEntryDto[]> {
  const [boardRows, groupRows, itemRows] = await Promise.all([
    listArchivedBoards(ctx),
    listArchivedGroups(ctx),
    listArchivedItems(ctx),
  ]);
  return [...boardRows, ...groupRows, ...itemRows].sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

async function unarchiveGroup(ctx: ServiceContext, groupId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ boardId: groups.boardId })
    .from(groups)
    .where(
      and(
        eq(groups.id, groupId),
        eq(groups.orgId, ctx.orgId),
        isNotNull(groups.archivedAt),
        isNull(groups.deletedAt),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError('Group');
  await setGroupArchived(ctx, row.boardId, groupId, false);
}

async function unarchiveItem(ctx: ServiceContext, itemId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.id, itemId),
        eq(items.orgId, ctx.orgId),
        isNotNull(items.archivedAt),
        isNull(items.deletedAt),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError('Item');
  await changeItemLifecycle(ctx, itemId, 'restore');
}

async function unarchiveOne(ctx: ServiceContext, type: TrashType, id: string): Promise<void> {
  if (type === 'board') {
    if (!contextHasPermission(ctx, 'board:write')) throw new NotFoundError('Board');
    await changeBoardLifecycle(ctx, id, 'unarchive');
  } else if (type === 'group') {
    if (!contextHasPermission(ctx, 'board:write')) throw new NotFoundError('Group');
    await unarchiveGroup(ctx, id);
  } else {
    await unarchiveItem(ctx, id);
  }
}

/** Puts archived boards, groups and items back. Each entry succeeds or fails on its own. */
export function restoreFromArchive(ctx: ServiceContext, input: TrashEntriesInput): Promise<TrashResultDto> {
  return runEach(ctx, input, unarchiveOne);
}

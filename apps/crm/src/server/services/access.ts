/**
 * Board / workspace level access control (layered on top of the org RBAC in `withApi`).
 *
 * Rules:
 *  - Every lookup filters by `org_id` → cross-org ids are indistinguishable from missing ones (404).
 *  - Owners/admins see everything in the org.
 *  - `main` boards in open workspaces are visible to all non-guest members.
 *  - Closed workspaces require a workspace membership.
 *  - `private` / `shareable` boards require an explicit board membership.
 *  - Guests only see boards they are explicitly a member of.
 *  - Board members with role `viewer` cannot write.
 */
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { crmBoardAllowsWrite } from '@kitstak/db/crm-read';
import { boardMembers, boards, dashboards, items, workspaceMembers, workspaces } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/http/errors';
import { isGuest, type ServiceContext } from './context';
import { adminMay, type AdminRight } from '../rbac/authorize';

export type AccessMode = 'read' | 'write';

export type BoardRow = typeof boards.$inferSelect;

interface BoardAccessRow {
  readonly board: BoardRow;
  readonly workspaceKind: 'open' | 'closed';
  readonly workspaceMember: boolean;
  readonly boardRole: 'owner' | 'editor' | 'viewer' | 'subscriber' | null;
}

async function loadBoardAccessRow(
  ctx: ServiceContext,
  boardId: string,
  options: { includeArchived?: boolean; includeDeleted?: boolean } = {},
): Promise<BoardAccessRow | null> {
  const userId = ctx.userId ?? '00000000-0000-0000-0000-000000000000';
  const conditions: SQL[] = [eq(boards.id, boardId), eq(boards.orgId, ctx.orgId)];
  if (!options.includeDeleted) conditions.push(isNull(boards.deletedAt));
  const rows = await ctx.db
    .select({
      board: boards,
      workspaceKind: workspaces.kind,
      workspaceMember: sql<boolean>`exists (select 1 from ${workspaceMembers} wm where wm.workspace_id = ${boards.workspaceId} and wm.user_id = ${userId})`,
      boardRole: boardMembers.role,
    })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .leftJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, userId)))
    .where(and(...conditions))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.board.archivedAt && !options.includeArchived) return null;
  return row;
}

function canSee(ctx: ServiceContext, row: BoardAccessRow): boolean {
  if (ctx.userId === null) return true; // system context (seed, scheduled jobs)
  if (adminMay(ctx, 'crm.boards.read_all')) return true;
  if (isGuest(ctx)) return row.boardRole !== null;
  if (row.workspaceKind === 'closed' && !row.workspaceMember && row.boardRole === null) return false;
  if (row.board.privacy !== 'main') return row.boardRole !== null;
  return true;
}

function canWrite(ctx: ServiceContext, row: BoardAccessRow): boolean {
  const admin = ctx.userId === null || adminMay(ctx, 'crm.boards.read_all');
  return crmBoardAllowsWrite({ admin, boardRole: row.boardRole });
}

/**
 * Load a board the caller may access in `mode`. Throws 404 when it does not exist, belongs to
 * another org or is invisible to the caller; 403 when visible but read-only.
 */
export async function requireBoard(
  ctx: ServiceContext,
  boardId: string,
  mode: AccessMode = 'read',
  options: { includeDeleted?: boolean } = {},
): Promise<BoardRow> {
  const row = await loadBoardAccessRow(ctx, boardId, { includeArchived: true, ...options });
  if (!row || !canSee(ctx, row)) throw new NotFoundError('Board');
  if (mode === 'write' && !canWrite(ctx, row)) {
    throw new ForbiddenError('You have view-only access to this board');
  }
  return row.board;
}

/** Whether the caller is the board owner (or an org admin) — required for destructive board ops. `right` is what lets an admin in. */
export async function requireBoardOwner(
  ctx: ServiceContext,
  boardId: string,
  right: AdminRight = 'crm.boards.read_all',
): Promise<BoardRow> {
  const row = await loadBoardAccessRow(ctx, boardId, { includeArchived: true, includeDeleted: true });
  if (!row || !canSee(ctx, row)) throw new NotFoundError('Board');
  if (ctx.userId === null || adminMay(ctx, right) || row.boardRole === 'owner') return row.board;
  if (row.board.createdBy === ctx.userId) return row.board;
  throw new ForbiddenError('Only board owners can do that');
}

export type ItemRow = typeof items.$inferSelect;

/**
 * The row lock every writer of an item takes before it reads the values it is about to change.
 * `values` is one jsonb blob that is written whole, so a writer that built it from an unlocked
 * read would put back the old value of a field another request changed in between. This is the
 * lock an UPDATE of the row takes anyway, taken earlier: the second writer waits here and then
 * reads the committed row. It does not block inserts of rows that reference the item (links,
 * updates, activity), which FOR UPDATE would.
 */
export const ITEM_WRITE_LOCK = 'no key update';

/**
 * Load an item (org-scoped, not deleted) and check access to its board. With `forUpdate` the row
 * is locked until the caller's transaction ends (see `ITEM_WRITE_LOCK`); the access check then runs
 * on the locked row.
 */
export async function requireItem(
  ctx: ServiceContext,
  itemId: string,
  mode: AccessMode = 'read',
  options: { includeDeleted?: boolean; forUpdate?: boolean } = {},
): Promise<{ item: ItemRow; board: BoardRow }> {
  const conditions: SQL[] = [eq(items.id, itemId), eq(items.orgId, ctx.orgId)];
  if (!options.includeDeleted) conditions.push(isNull(items.deletedAt));
  const query = ctx.db
    .select()
    .from(items)
    .where(and(...conditions))
    .limit(1);
  const [item] = await (options.forUpdate ? query.for(ITEM_WRITE_LOCK) : query);
  if (!item) throw new NotFoundError('Item');
  try {
    const board = await requireBoard(ctx, item.boardId, mode);
    return { item, board };
  } catch (error) {
    if (error instanceof NotFoundError) throw new NotFoundError('Item');
    throw error;
  }
}

/** The user whose reads are limited, or null for a system caller, an owner or an admin: they see the whole org. */
const limitedUser = (ctx: ServiceContext): string | null =>
  adminMay(ctx, 'crm.boards.read_all') ? null : ctx.userId;

/**
 * SQL predicate restricting `boards` rows to those visible to the caller. Used by list and
 * search queries so access rules are applied in the database, not post-filtered.
 */
export function visibleBoardsPredicate(ctx: ServiceContext): SQL {
  const base = and(eq(boards.orgId, ctx.orgId), isNull(boards.deletedAt)) as SQL;
  const userId = limitedUser(ctx);
  if (userId === null) return base;
  const isBoardMember = sql`exists (select 1 from ${boardMembers} bm where bm.board_id = ${boards.id} and bm.user_id = ${userId})`;
  if (isGuest(ctx)) return and(base, isBoardMember) as SQL;
  const workspaceVisible = sql`exists (select 1 from ${workspaces} w where w.id = ${boards.workspaceId} and (w.kind = 'open' or exists (select 1 from ${workspaceMembers} wm where wm.workspace_id = w.id and wm.user_id = ${userId})))`;
  return and(base, or(isBoardMember, and(eq(boards.privacy, 'main'), workspaceVisible))) as SQL;
}

/** SQL predicate for `workspaces` rows the caller may open. `requireWorkspace` reads by it too. */
export function visibleWorkspacesPredicate(ctx: ServiceContext): SQL {
  const base = and(eq(workspaces.orgId, ctx.orgId), isNull(workspaces.deletedAt)) as SQL;
  const userId = limitedUser(ctx);
  if (userId === null) return base;
  return and(
    base,
    or(
      eq(workspaces.kind, 'open'),
      sql`exists (select 1 from ${workspaceMembers} wm where wm.workspace_id = ${workspaces.id} and wm.user_id = ${userId})`,
    ),
  ) as SQL;
}

/**
 * SQL predicate for `dashboards` rows the caller may open. `requireDashboard` (dashboards.ts)
 * reads by it too. A private dashboard is its creator's and the admins', and one in a workspace needs
 * that workspace. The name of a dashboard is held to the same rule as the dashboard.
 */
export function visibleDashboardsPredicate(ctx: ServiceContext): SQL {
  const base = and(eq(dashboards.orgId, ctx.orgId), isNull(dashboards.deletedAt)) as SQL;
  const workspace = or(
    isNull(dashboards.workspaceId),
    inArray(
      dashboards.workspaceId,
      ctx.db.select({ id: workspaces.id }).from(workspaces).where(visibleWorkspacesPredicate(ctx)),
    ),
  );
  const userId = limitedUser(ctx);
  if (userId === null) return and(base, workspace) as SQL;
  return and(
    base,
    workspace,
    or(sql`${dashboards.config} ->> 'privacy' is distinct from 'private'`, eq(dashboards.createdBy, userId)),
  ) as SQL;
}

/** Ids among `boardIds` the caller can see (order not preserved). */
export async function filterVisibleBoardIds(
  ctx: ServiceContext,
  boardIds: readonly string[],
): Promise<string[]> {
  if (boardIds.length === 0) return [];
  const rows = await ctx.db
    .select({ id: boards.id })
    .from(boards)
    .where(and(inArray(boards.id, [...boardIds]), visibleBoardsPredicate(ctx)));
  return rows.map((row) => row.id);
}

/** Workspace lookup honoring closed-workspace membership. */
export async function requireWorkspace(
  ctx: ServiceContext,
  workspaceId: string,
): Promise<typeof workspaces.$inferSelect> {
  const [row] = await ctx.db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), visibleWorkspacesPredicate(ctx)))
    .limit(1);
  if (!row) throw new NotFoundError('Workspace');
  return row;
}

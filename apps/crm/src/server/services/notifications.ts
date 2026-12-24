/**
 * In-app notifications (bell / inbox). The notification a person sees, with its words and its read
 * state, is in the shared service, `@kitstak/notifications`, as app `crm` (CORE-17).
 * `crm.notifications` holds a row with the same id: what it is about (board, item, update), which
 * removes it with that record, and how far its email got.
 */
import { randomUUID } from 'node:crypto';
import {
  addNotifications,
  changeNotificationsRead,
  countUnreadNotifications,
  listNotifications as listItems,
} from '@kitstak/notifications';
import { and, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { boards, items, member, notifications, updates, user } from '@/server/db/schema';
import { NotFoundError } from '@/server/http/errors';
import { publish } from '@/server/realtime/publisher';
import { concurrently, type ServiceContext } from './context';
import type { NotificationDto, NotificationKind } from './contracts/dto';
import { decodeCursor, encodeCursor, timeIdCursorSchema, toPage, type Page } from './pagination';

export interface NotifyInput {
  readonly kind: NotificationKind;
  readonly recipients: readonly string[];
  readonly boardId?: string | null;
  readonly itemId?: string | null;
  readonly updateId?: string | null;
  readonly payload?: Record<string, unknown>;
  /** Notify the actor too (default false: never notify yourself). */
  readonly includeActor?: boolean;
}

/** Directly addressed events still notify after an item is muted (monday parity). */
const DIRECT_KINDS: ReadonlySet<NotificationKind> = new Set(['mention', 'assigned', 'invitation']);

/** Users who unsubscribed from an item (board settings `itemSubscribers[itemId].removed`). */
async function mutedForItem(ctx: ServiceContext, boardId: string, itemId: string): Promise<Set<string>> {
  const [row] = await ctx.db
    .select({ settings: boards.settings })
    .from(boards)
    .where(and(eq(boards.id, boardId), eq(boards.orgId, ctx.orgId)))
    .limit(1);
  const map = (row?.settings as { itemSubscribers?: Record<string, { removed?: unknown }> } | undefined)
    ?.itemSubscribers;
  const removed = map?.[itemId]?.removed;
  return new Set(Array.isArray(removed) ? removed.filter((id): id is string => typeof id === 'string') : []);
}

/** Create notifications for org members among `recipients`. Returns recipient ids notified. */
export async function notify(ctx: ServiceContext, input: NotifyInput): Promise<string[]> {
  let recipients = [...new Set(input.recipients)];
  if (!input.includeActor && ctx.userId) recipients = recipients.filter((id) => id !== ctx.userId);
  if (recipients.length > 0 && input.itemId && input.boardId && !DIRECT_KINDS.has(input.kind)) {
    // People who turned notifications off for this item (item panel / notification "…" menu).
    const muted = await mutedForItem(ctx, input.boardId, input.itemId);
    if (muted.size > 0) recipients = recipients.filter((id) => !muted.has(id));
  }
  if (recipients.length === 0) return [];
  const members = await ctx.db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, ctx.orgId), inArray(member.userId, recipients)));
  const valid = members.map((row) => row.userId);
  if (valid.length === 0) return [];
  const payload = {
    ...(input.payload ?? {}),
    ...(ctx.automation ? { automationId: ctx.automation.automationId } : {}),
  };
  const rows = valid.map((userId) => ({ id: randomUUID(), userId, kind: input.kind, actorId: ctx.userId }));
  await ctx.db.transaction(async (tx) => {
    // The service first: the trigger of drizzle/0014 copies only a row the service does not have.
    await addNotifications(
      tx,
      { orgId: ctx.orgId, app: 'crm' },
      rows.map((row) => ({ ...row, params: payload })),
    );
    await tx.insert(notifications).values(
      rows.map((row) => ({
        ...row,
        orgId: ctx.orgId,
        boardId: input.boardId ?? null,
        itemId: input.itemId ?? null,
        updateId: input.updateId ?? null,
        payload,
      })),
    );
  });
  await publish(ctx.db, {
    type: 'notifications.changed',
    orgId: ctx.orgId,
    userIds: valid,
    actorId: ctx.userId,
  });
  return valid;
}

export const listNotificationsQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  filter: z.enum(['all', 'unread', 'mentions', 'assigned']).default('all'),
  /** Only notifications about this board. */
  boardId: z.uuid().optional(),
  /** Case-insensitive match on item / board name or the payload preview. */
  q: z.string().trim().max(120).optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

/** Case-insensitive match on item / board / actor name or payload text (needs those joins). */
function textMatch(q: string): SQL {
  const pattern = `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return or(
    ilike(items.name, pattern),
    ilike(boards.name, pattern),
    ilike(user.name, pattern),
    sql`${notifications.payload}->>'preview' ilike ${pattern}`,
    sql`${notifications.payload}->>'message' ilike ${pattern}`,
  ) as SQL;
}

/** Hide notifications whose update was deleted (soft delete keeps the row around). */
const notDangling: SQL = sql`not exists (select 1 from ${updates} where ${updates.id} = ${notifications.updateId} and ${updates.deletedAt} is not null)`;

/** The person's own list in the service. */
const inbox = (ctx: ServiceContext) => ({ orgId: ctx.orgId, app: 'crm', userId: requireUser(ctx) }) as const;

/** The ids of the person's notifications whose record matches. Narrows a read of the service. */
const about = (ctx: ServiceContext, ...conditions: SQL[]) =>
  ctx.db
    .select({ id: notifications.id })
    .from(notifications)
    .leftJoin(boards, eq(boards.id, notifications.boardId))
    .leftJoin(items, eq(items.id, notifications.itemId))
    .leftJoin(user, eq(user.id, notifications.actorId))
    .where(
      and(eq(notifications.orgId, ctx.orgId), eq(notifications.userId, requireUser(ctx)), ...conditions),
    );

/**
 * Older than the last row of the page before. The cursor names that row, and its own time is used, so
 * notices made at the same moment are never skipped. Its time in the cursor is for a row that is gone.
 */
const olderThan = ([at, id]: readonly [string, string]): SQL =>
  sql`(${notifications.createdAt}, ${notifications.id}) < (
    coalesce((select last.created_at from crm.notifications last where last.id = ${id}::uuid and last.org_id = ${notifications.orgId}), ${at}::timestamptz), ${id}::uuid)`;

const FILTERS = {
  all: {},
  unread: { unreadOnly: true },
  mentions: { kinds: ['mention'] },
  assigned: { kinds: ['assigned'] },
} as const;

function requireUser(ctx: ServiceContext): string {
  if (!ctx.userId) throw new Error('Notifications require a user context');
  return ctx.userId;
}

export async function listNotifications(
  ctx: ServiceContext,
  query: ListNotificationsQuery,
): Promise<Page<NotificationDto> & { unreadCount: number }> {
  const cursor = decodeCursor(query.cursor, timeIdCursorSchema);
  const conditions: SQL[] = [notDangling];
  if (query.boardId) conditions.push(eq(notifications.boardId, query.boardId));
  if (query.q) conditions.push(textMatch(query.q));
  if (cursor) conditions.push(olderThan(cursor));
  const [found, unreadCount] = await concurrently(ctx, [
    () =>
      listItems(ctx.db, inbox(ctx), {
        ...FILTERS[query.filter],
        limit: query.limit + 1,
        within: about(ctx, ...conditions),
      }),
    () => countUnread(ctx),
  ]);
  const page = toPage(found, query.limit, (entry) => encodeCursor([entry.createdAt.toISOString(), entry.id]));
  const records = new Map(
    page.items.length === 0
      ? []
      : (
          await ctx.db
            .select({
              id: notifications.id,
              boardId: notifications.boardId,
              itemId: notifications.itemId,
              updateId: notifications.updateId,
              actorId: user.id,
              actorName: user.name,
              actorEmail: user.email,
              actorImage: user.image,
              actorTitle: user.title,
              boardName: boards.name,
              itemName: items.name,
            })
            .from(notifications)
            .leftJoin(user, eq(user.id, notifications.actorId))
            .leftJoin(boards, eq(boards.id, notifications.boardId))
            .leftJoin(items, eq(items.id, notifications.itemId))
            .where(
              and(
                eq(notifications.orgId, ctx.orgId),
                inArray(
                  notifications.id,
                  page.items.map((entry) => entry.id),
                ),
              ),
            )
        ).map((row) => [row.id, row] as const),
  );
  return {
    unreadCount,
    nextCursor: page.nextCursor,
    items: page.items.flatMap((entry) => {
      const record = records.get(entry.id);
      // Deleted between the two reads.
      if (!record) return [];
      return [
        {
          id: entry.id,
          kind: entry.kind as NotificationKind,
          actor:
            record.actorId && record.actorName
              ? {
                  id: record.actorId,
                  name: record.actorName,
                  email: record.actorEmail ?? '',
                  image: record.actorImage,
                  title: record.actorTitle,
                }
              : null,
          boardId: record.boardId,
          boardName: record.boardName,
          itemId: record.itemId,
          itemName: record.itemName,
          updateId: record.updateId,
          payload: entry.params,
          readAt: entry.readAt?.toISOString() ?? null,
          createdAt: entry.createdAt.toISOString(),
        },
      ];
    }),
  };
}

export async function countUnread(ctx: ServiceContext): Promise<number> {
  return countUnreadNotifications(ctx.db, inbox(ctx), { within: about(ctx, notDangling) });
}

export const markNotificationsSchema = z
  .object({
    ids: z.array(z.uuid()).max(500).optional(),
    all: z.boolean().optional(),
    read: z.boolean().default(true),
    /** With `all`: limit to the panel's active board filter / search. */
    boardId: z.uuid().optional(),
    q: z.string().trim().max(120).optional(),
  })
  .refine((value) => value.all === true || (value.ids && value.ids.length > 0), {
    message: 'Provide ids or all: true',
  });
export type MarkNotificationsInput = z.infer<typeof markNotificationsSchema>;

export async function markNotifications(
  ctx: ServiceContext,
  input: MarkNotificationsInput,
): Promise<{ updated: number; unreadCount: number; ids: string[] }> {
  const userId = requireUser(ctx);
  const conditions: SQL[] = [];
  if (input.all && input.boardId) conditions.push(eq(notifications.boardId, input.boardId));
  if (input.all && input.q) conditions.push(textMatch(input.q));
  // Only rows whose state actually changes, so `ids` is exactly what an Undo must revert.
  const ids = await changeNotificationsRead(ctx.db, inbox(ctx), input.read, {
    ...(!input.all && input.ids ? { ids: input.ids } : {}),
    within: about(ctx, ...conditions),
  });
  await publish(ctx.db, {
    type: 'notifications.changed',
    orgId: ctx.orgId,
    userIds: [userId],
    actorId: userId,
  });
  return {
    updated: ids.length,
    unreadCount: await countUnread(ctx),
    ids,
  };
}

/**
 * Permanently remove one of the caller's notifications (row "…" → Delete). Its row in the service goes
 * with it, by the trigger of drizzle/0014; the same for `retractUpdateNotifications`.
 */
export async function deleteNotification(
  ctx: ServiceContext,
  notificationId: string,
): Promise<{ id: string; unreadCount: number }> {
  const userId = requireUser(ctx);
  const removed = await ctx.db
    .delete(notifications)
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.orgId, ctx.orgId),
        eq(notifications.userId, userId),
      ),
    )
    .returning({ id: notifications.id });
  if (removed.length === 0) throw new NotFoundError('Notification');
  await publish(ctx.db, {
    type: 'notifications.changed',
    orgId: ctx.orgId,
    userIds: [userId],
    actorId: userId,
  });
  return { id: notificationId, unreadCount: await countUnread(ctx) };
}

/**
 * Remove the notifications an update (and its replies) created, for every recipient, and tell
 * their open panels. Called when an update is deleted so no panel keeps showing its preview or
 * deep-links to it.
 */
export async function retractUpdateNotifications(
  ctx: ServiceContext,
  updateIds: readonly string[],
): Promise<number> {
  if (updateIds.length === 0) return 0;
  const removed = await ctx.db
    .delete(notifications)
    .where(and(eq(notifications.orgId, ctx.orgId), inArray(notifications.updateId, [...updateIds])))
    .returning({ userId: notifications.userId });
  const userIds = [...new Set(removed.map((row) => row.userId))];
  if (userIds.length > 0)
    await publish(ctx.db, { type: 'notifications.changed', orgId: ctx.orgId, userIds, actorId: ctx.userId });
  return removed.length;
}

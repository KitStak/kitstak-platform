/**
 * Inbox notifications + task watchers.
 *
 * Emission rules (called by the domain layer, inside the mutation's transaction):
 *  - assign: the new assignee gets `assigned` (unless they assigned themselves).
 *  - mention: each mentioned member gets `mention`.
 *  - comment: watchers (minus author + mentioned) get `comment`.
 *  - status change: watchers + assignee (minus actor) get `status_changed`.
 * The actor never notifies themselves. Per-user kind toggles (prefs.notifications) are honored.
 * Participants (creator, assignee, commenters, mentioned) automatically become watchers.
 *
 * The inbox itself is the shared service, `@kitstak/notifications` (notification-store.ts).
 */
import 'server-only';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  archiveNotifications as archiveItems,
  countNotificationsByKind,
  countUnreadNotifications,
  listNotifications as listItems,
  markNotificationsRead as markRead,
  markNotificationsUnread,
  restoreNotifications,
  type KindCount,
  type NotificationItem,
  type PageEnd,
} from '@kitstak/notifications';
import { db, type Executor } from '@/server/db';
import { notifications, userPrefs, watchers } from '@/server/db/schema';
import type { NotificationKind } from '@/lib/constants';
import type { NotificationDTO } from '@/lib/types';
import { iso, isoRequired, type DomainContext } from './_shared';
import { storeNotifications } from './notification-store';
import { visibleNotificationsWhere } from './notification-visibility';
import { requireTask } from './access';
import { invalid } from '@/server/errors';
import { scheduleAutomationSweep } from './automation-sweep';
import { scheduleIntegrationEvents } from '@/server/integrations/events';
import { ensureDueReminders } from './due-reminders';
import { filterOrgMembers } from './people';

export interface NotifyInput {
  readonly recipients: readonly (string | null | undefined)[];
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body?: string | null;
  readonly url?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly commentId?: string | null;
}

/** Insert notifications for each eligible recipient. Returns how many were created. */
export async function notify(executor: Executor, ctx: DomainContext, input: NotifyInput): Promise<number> {
  const candidates = [...new Set(input.recipients.filter((id): id is string => Boolean(id)))].filter(
    (id) => !(ctx.actorKind === 'user' && id === ctx.userId),
  );
  if (candidates.length === 0) return 0;
  const members = await filterOrgMembers(ctx, candidates, executor);
  if (members.length === 0) return 0;
  const prefRows = await executor
    .select({ userId: userPrefs.userId, prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(and(eq(userPrefs.orgId, ctx.orgId), inArray(userPrefs.userId, members)));
  const muted = new Set(
    prefRows
      .filter((row) => {
        const toggles = (row.prefs as { notifications?: Record<string, boolean> }).notifications;
        return toggles?.[input.kind] === false;
      })
      .map((row) => row.userId),
  );
  const recipients = members.filter((id) => !muted.has(id));
  if (recipients.length === 0) return 0;
  await storeNotifications(
    executor,
    ctx.orgId,
    recipients.map((userId) => ({
      userId,
      actorId: ctx.actorKind === 'user' ? ctx.userId : null,
      kind: input.kind,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      commentId: input.commentId ?? null,
      title: input.title.slice(0, 300),
      body: input.body ? input.body.slice(0, 1000) : null,
      url: input.url ?? null,
    })),
  );
  return recipients.length;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function toDTO(item: NotificationItem): NotificationDTO {
  return {
    id: item.id,
    kind: item.kind as NotificationKind,
    actorId: item.actorId,
    projectId: text(item.params.projectId),
    taskId: text(item.params.taskId),
    commentId: text(item.params.commentId),
    title: text(item.params.title) ?? '',
    body: text(item.params.body),
    url: item.url,
    readAt: iso(item.readAt),
    archivedAt: iso(item.archivedAt),
    createdAt: isoRequired(item.createdAt),
  };
}

const inbox = (ctx: DomainContext) => ({ orgId: ctx.orgId, app: 'projects', userId: ctx.userId }) as const;

/** The ids of the person's notifications whose record they may open now. */
const visible = (ctx: DomainContext, more?: SQL) =>
  db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(visibleNotificationsWhere(ctx), more));

const ABOUT_PROGRAMS = sql`exists (select 1 from pm.projects p where p.id = ${notifications.projectId} and p.kind = 'program')`;

const FILTER_KINDS = {
  mentions: ['mention'],
  assigned: ['assigned'],
  comments: ['comment'],
  due: ['due_soon', 'overdue'],
} as const;

/** `programs`: the inbox "Programs" chip (docs/programs/SPEC.md 5.17), notifications about program work only. */
export type InboxFilter =
  'all' | 'unread' | 'archived' | 'mentions' | 'assigned' | 'comments' | 'due' | 'programs';

export interface InboxPage {
  readonly items: readonly NotificationDTO[];
  readonly nextCursor: string | null;
  readonly unread: number;
  /** How many notifications each tab holds, so a tab with none is not drawn (UI-NOISE.md rule 2). */
  readonly counts: Readonly<Record<InboxFilter, number>>;
}

async function inboxCounts(ctx: DomainContext, unread: number): Promise<Record<InboxFilter, number>> {
  const kinds = await countNotificationsByKind(db, inbox(ctx), { within: visible(ctx) });
  const programs = await countNotificationsByKind(db, inbox(ctx), { within: visible(ctx, ABOUT_PROGRAMS) });
  const listed = (rows: readonly KindCount[], only?: readonly string[]) =>
    rows.reduce((sum, row) => sum + (!only || only.includes(row.kind) ? row.listed : 0), 0);
  return {
    all: listed(kinds),
    unread,
    mentions: listed(kinds, FILTER_KINDS.mentions),
    assigned: listed(kinds, FILTER_KINDS.assigned),
    comments: listed(kinds, FILTER_KINDS.comments),
    due: listed(kinds, FILTER_KINDS.due),
    programs: listed(programs),
    archived: kinds.reduce((sum, row) => sum + row.archived, 0),
  };
}

const pageEndSchema = z.tuple([z.iso.datetime(), z.uuid()]);
/** Below every real id, so a time alone means strictly older than it. */
const NO_ID = '00000000-0000-0000-0000-000000000000';

/** `time_id` of the last notification of a page. A page opened before F-215 sends the time alone. */
function pageEnd(cursor: string): PageEnd {
  const [at, id = NO_ID, ...rest] = cursor.split('_');
  const parsed = pageEndSchema.safeParse([at, id]);
  if (!parsed.success || rest.length > 0) throw invalid('That page of the inbox could not be found.');
  return { createdAt: new Date(parsed.data[0]), id: parsed.data[1] };
}

export async function listNotifications(
  ctx: DomainContext,
  options: { readonly filter?: InboxFilter; readonly before?: string; readonly limit?: number } = {},
): Promise<InboxPage> {
  const filter = options.filter ?? 'all';
  const limit = Math.min(options.limit ?? 50, 199);
  const rows = await listItems(db, inbox(ctx), {
    limit: limit + 1,
    archived: filter === 'archived',
    unreadOnly: filter === 'unread',
    within: visible(ctx, filter === 'programs' ? ABOUT_PROGRAMS : undefined),
    ...(filter in FILTER_KINDS ? { kinds: FILTER_KINDS[filter as keyof typeof FILTER_KINDS] } : {}),
    ...(options.before ? { before: pageEnd(options.before) } : {}),
  });
  const items = rows.slice(0, limit).map(toDTO);
  const last = items.at(-1);
  const unread = await unreadCount(ctx);
  return {
    items,
    nextCursor: rows.length > limit && last ? `${last.createdAt}_${last.id}` : null,
    unread,
    counts: await inboxCounts(ctx, unread),
  };
}

export async function unreadCount(ctx: DomainContext): Promise<number> {
  // Lazily create due-today / overdue reminders (throttled per person, see due-reminders.ts).
  await ensureDueReminders(ctx);
  // Scheduled automation triggers (due soon / overdue / CRM / WMS) run after the response.
  scheduleAutomationSweep(ctx);
  // CRM/WMS events (deal stage changes, orders shipped, tasks created there) → automations.
  scheduleIntegrationEvents(ctx);
  return countUnreadNotifications(db, inbox(ctx), { within: visible(ctx) });
}

export async function markNotificationsRead(
  ctx: DomainContext,
  ids: readonly string[],
  read = true,
): Promise<void> {
  const within = visible(ctx);
  if (read) await markRead(db, inbox(ctx), ids, { within });
  else await markNotificationsUnread(db, inbox(ctx), ids, { within });
}

export async function markAllNotificationsRead(ctx: DomainContext): Promise<number> {
  return markRead(db, inbox(ctx), undefined, { within: visible(ctx), listedOnly: true });
}

export async function archiveNotifications(
  ctx: DomainContext,
  ids: readonly string[],
  archived = true,
): Promise<void> {
  const within = visible(ctx);
  // Archiving leaves the read state alone, so Undo brings an unread item back as unread.
  if (archived) await archiveItems(db, inbox(ctx), ids, { within, keepUnread: true });
  else await restoreNotifications(db, inbox(ctx), ids, { within });
}

// --- Watchers -------------------------------------------------------------------------------

export async function listWatcherIds(taskId: string, executor: Executor = db): Promise<string[]> {
  const rows = await executor
    .select({ userId: watchers.userId })
    .from(watchers)
    .where(eq(watchers.taskId, taskId));
  return rows.map((row) => row.userId);
}

/** Idempotently adds watchers (participants auto-follow). */
export async function addWatchers(
  executor: Executor,
  ctx: DomainContext,
  taskId: string,
  userIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return;
  const members = await filterOrgMembers(ctx, ids, executor);
  if (members.length === 0) return;
  await executor
    .insert(watchers)
    .values(members.map((userId) => ({ taskId, userId, orgId: ctx.orgId })))
    .onConflictDoNothing();
}

/** Follow / unfollow a task as the actor (or, with `userId`, someone else — editors only). */
export async function setWatching(
  ctx: DomainContext,
  taskId: string,
  watching: boolean,
  userId?: string,
): Promise<void> {
  const target = userId ?? ctx.userId;
  await requireTask(ctx, taskId, target === ctx.userId ? 'project:read' : 'task:update');
  if (watching) {
    await addWatchers(db, ctx, taskId, [target]);
  } else {
    await db.delete(watchers).where(and(eq(watchers.taskId, taskId), eq(watchers.userId, target)));
  }
}

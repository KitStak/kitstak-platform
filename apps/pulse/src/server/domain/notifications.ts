/**
 * In app notifications, kept by the shared service (@kitstak/notifications, app `pulse`). Rows hold `{ kind, params }` only: numbers and
 * ids, never a sentence. Words are made at read time for the reader, so a person who may not
 * see money never receives it. The actor is never notified.
 */
import 'server-only';
import { pulseAllows } from '@kitstak/pulse-bridge/authorize';
import {
  addNotifications,
  archiveNotifications as archiveShared,
  countUnreadNotifications as countShared,
  isInternalPath,
  listNotifications as listShared,
  markNotificationsRead as markShared,
  purgeReadNotifications,
  removeAppNotifications,
  removeLinkedNotifications,
} from '@kitstak/notifications';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { NotificationDTO } from '@/lib/types';
import { iso, isoRequired, isUuid, type DomainContext } from './_shared';
import { pulseAccessFor } from './access';
import { renderAlertWords } from './alert-words';

const ALERT_KEY = '_alertId';
const JOB_KEY = '_jobId';
const reader = (ctx: DomainContext) => ({ orgId: ctx.orgId, userId: ctx.userId, app: 'pulse' }) as const;

export interface NotifyInput {
  readonly kind: string;
  readonly params?: Record<string, unknown>;
  /** A path inside Pulse that starts with one slash. */
  readonly url?: string | null;
  readonly alertId?: string | null;
  readonly jobId?: string | null;
}

/** Fans one notification out to `userIds`, minus the actor. Call inside the write transaction. */
export const notify = scoped(async function notify(
  executor: Executor,
  ctx: DomainContext,
  userIds: readonly string[],
  input: NotifyInput,
): Promise<number> {
  const wanted = [...new Set(userIds)].filter((id) => id !== ctx.userId || ctx.actorKind !== 'user');
  if (wanted.length === 0) return 0;
  // People can turn a kind of notification off for themselves (Settings, Notifications).
  const switchKey = input.kind.replace(/^alert:/, '');
  const muted = new Set(
    (
      await executor.execute(
        sql`SELECT user_id FROM pulse.user_prefs WHERE org_id = ${ctx.orgId} AND prefs->'notify'->>${switchKey} = 'false' AND user_id = ANY(ARRAY[${sql.join(
          wanted.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[])`,
      )
    ).rows.map((row) => String((row as { user_id: string }).user_id)),
  );
  const targets = wanted.filter((id) => !muted.has(id));
  if (targets.length === 0) return 0;
  const url = input.url && isInternalPath(input.url) ? input.url : null;
  // The alert and the job travel in params, under names no alert uses for its own numbers.
  const params = {
    ...(input.params ?? {}),
    ...(input.alertId ? { [ALERT_KEY]: input.alertId } : {}),
    ...(input.jobId ? { [JOB_KEY]: input.jobId } : {}),
  };
  await addNotifications(
    executor,
    { orgId: ctx.orgId, app: 'pulse' },
    targets.map((userId) => ({ userId, kind: input.kind, params, url })),
  );
  return targets.length;
}, 1);

export const listNotifications = scoped(async function listNotifications(
  ctx: DomainContext,
  options: { unreadOnly?: boolean; limit?: number } = {},
): Promise<NotificationDTO[]> {
  const access = await pulseAccessFor(ctx);
  if (!pulseAllows(ctx, access.role, access.seesMoneySwitch, 'pulse:read', access.assignments)) return [];
  const found = await listShared(db, reader(ctx), {
    unreadOnly: options.unreadOnly,
    limit: Math.min(options.limit ?? 50, 200),
  });
  return found.map((row) => {
    const { [ALERT_KEY]: alertId, [JOB_KEY]: jobId, ...params } = row.params;
    const words = renderAlertWords(row.kind.replace(/^alert:/, ''), params, access.seesMoney);
    return {
      id: row.id,
      kind: row.kind,
      title: words.title,
      body: words.body,
      url: row.url,
      alertId: typeof alertId === 'string' ? alertId : null,
      jobId: typeof jobId === 'string' ? jobId : null,
      readAt: iso(row.readAt),
      createdAt: isoRequired(row.createdAt),
    };
  });
});

export const countUnreadNotifications = scoped(async function countUnreadNotifications(
  ctx: DomainContext,
): Promise<number> {
  return countShared(db, reader(ctx));
});

/** Marks the caller's notifications read: the given ids, or all of them. Returns how many changed. */
export const markNotificationsRead = scoped(async function markNotificationsRead(
  ctx: DomainContext,
  ids?: readonly string[],
): Promise<number> {
  const list = ids?.filter(isUuid);
  if (ids && (!list || list.length === 0)) return 0;
  return markShared(db, reader(ctx), list);
});

export const archiveNotifications = scoped(async function archiveNotifications(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<number> {
  const list = ids.filter(isUuid);
  if (list.length === 0) return 0;
  return archiveShared(db, reader(ctx), list);
});

/** Removes the notifications about alerts or jobs that are being deleted, for every reader. */
export const removeNotificationsAbout = scoped(async function removeNotificationsAbout(
  executor: Executor,
  orgId: string,
  what: 'alert' | 'job',
  ids: readonly string[],
): Promise<number> {
  return removeLinkedNotifications(
    executor,
    { orgId, app: 'pulse' },
    what === 'alert' ? ALERT_KEY : JOB_KEY,
    ids,
  );
}, 1);

/** Removes every Pulse notification of one organization ("Delete all Pulse data"). */
export const removeAllNotifications = scoped(async function removeAllNotifications(
  executor: Executor,
  orgId: string,
): Promise<number> {
  return removeAppNotifications(executor, { orgId, app: 'pulse' });
}, 1);

/** Removes notifications read before `readBefore` (daily retention). */
export const purgeOldNotifications = scoped(async function purgeOldNotifications(
  executor: Executor,
  orgId: string,
  readBefore: Date,
): Promise<number> {
  return purgeReadNotifications(executor, { orgId, app: 'pulse' }, readBefore);
}, 1);

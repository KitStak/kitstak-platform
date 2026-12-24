/**
 * Where Projects notifications are kept (CORE-17). The notification a person sees, with its words,
 * its read state and whether it was put away, is in the shared service, `@kitstak/notifications`, as
 * app `projects`. `pm.notifications` holds a row with the same id: what the notification is about
 * (project, task, comment), which decides who may still see it and removes it with that record, and
 * how far its email got.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { addNotifications, isInternalPath } from '@kitstak/notifications';
import type { Executor } from '@/server/db';
import { notifications } from '@/server/db/schema';

export type NewNotification = Omit<
  typeof notifications.$inferInsert,
  'id' | 'orgId' | 'readAt' | 'archivedAt' | 'emailHandledAt' | 'emailedAt' | 'createdAt'
>;

/** Adds notifications for people of one organization, in both places or in neither. */
export async function storeNotifications(
  executor: Executor,
  orgId: string,
  input: readonly NewNotification[],
): Promise<void> {
  if (input.length === 0) return;
  const rows = input.map((row) => ({ ...row, id: randomUUID(), orgId }));
  await executor.transaction(async (tx) => {
    // The service first: the trigger of drizzle/0021 copies only a row the service does not have.
    await addNotifications(
      tx,
      { orgId, app: 'projects' },
      rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        actorId: row.actorId ?? null,
        kind: row.kind,
        url: row.url && isInternalPath(row.url) ? row.url : null,
        params: {
          title: row.title,
          body: row.body ?? null,
          projectId: row.projectId ?? null,
          taskId: row.taskId ?? null,
          commentId: row.commentId ?? null,
        },
      })),
    );
    await tx.insert(notifications).values(rows);
  });
}

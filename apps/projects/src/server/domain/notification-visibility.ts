import 'server-only';
import { resolveAppAssignments, usesCoreRoles } from '@kitstak/db/member-roles';
import { projectOrgRole } from '@kitstak/pm-bridge/permissions';
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { parseOrgRole } from '@/lib/permissions';
import { db, type Executor } from '@/server/db';
import { comments, goals, notifications } from '@/server/db/schema';
import type { DomainContext } from './_shared';
import { visibleProjectIds, visibleTaskIds } from './access';
import { admittedToProjects } from './authz';
import { visibleGoalsWhere } from './goals';

/** A move can leave the notification pointing to a different project than the live task.
 * Check both, and resolve a goal check-in by its stored URL (there is no goal_id column). */
export function visibleNotificationsWhere(ctx: DomainContext): SQL {
  const projects = visibleProjectIds(ctx);
  const tasks = visibleTaskIds(ctx);
  const readableComments = db
    .select({ id: comments.id })
    .from(comments)
    .where(
      and(
        eq(comments.orgId, ctx.orgId),
        isNull(comments.deletedAt),
        inArray(comments.projectId, projects),
        inArray(comments.taskId, tasks),
      ),
    );
  const goalLinks = db
    .select({ url: sql<string>`'/goals?goal=' || ${goals.id}::text` })
    .from(goals)
    .where(visibleGoalsWhere(ctx, { history: true }));
  return and(
    eq(notifications.orgId, ctx.orgId),
    eq(notifications.userId, ctx.userId),
    or(isNull(notifications.projectId), inArray(notifications.projectId, projects)),
    or(isNull(notifications.taskId), inArray(notifications.taskId, tasks)),
    or(isNull(notifications.commentId), inArray(notifications.commentId, readableComments)),
    or(
      isNull(notifications.url),
      sql`${notifications.url} not like '/goals?goal=%'`,
      inArray(notifications.url, goalLinks),
    ),
  ) as SQL;
}

/** The scheduler must use the recipient's live assignments, even for rows queued before a revocation. */
export async function visibleMailIds(
  tx: Executor,
  orgId: string,
  userId: string,
  role: string | null,
  ids: string[],
) {
  const legacy = parseOrgRole(role);
  if (!legacy || !ids.length) return new Set<string>();
  const assignments = usesCoreRoles('projects')
    ? await resolveAppAssignments(tx, { orgId, userId, app: 'projects' }, [])
    : undefined;
  if (!admittedToProjects(assignments)) return new Set<string>();
  const ctx: DomainContext = {
    orgId,
    userId,
    orgSlug: '',
    userName: '',
    actorKind: 'user',
    orgRole: projectOrgRole(assignments, legacy),
    assignments,
  };
  const rows = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(inArray(notifications.id, ids), visibleNotificationsWhere(ctx)));
  return new Set(rows.map((row) => row.id));
}

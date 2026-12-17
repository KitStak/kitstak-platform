import 'server-only';
import { admittedToProjects } from './domain/authz';
import { projectRef } from './http/project-param';
import type { DomainContext } from './domain/_shared';
import { forbidden } from './errors';
import { domainAccess } from '@kitstak/capabilities';
import { unscopedAssignments } from '@kitstak/permissions';
import type { OrgAction } from '@/lib/permissions';

export type Permission =
  | OrgAction
  | 'core.org.read'
  | 'project:read'
  | 'project:update'
  | 'project:manage_members'
  | 'project:delete'
  | 'task:create'
  | 'task:update'
  | 'task:delete';

/** A project role applies only within the selected record. For lists, guest-visible and
 * mixed-resource workflows, require Core membership here and scope each row in the domain. */
export async function requirePermission(ctx: DomainContext, permission: Permission, input: unknown) {
  if (!permission || !ctx.orgId || !ctx.userId || !admittedToProjects(ctx.assignments)) throw forbidden();
  if (permission === 'core.org.read') {
    const assignments = unscopedAssignments(ctx.coreAssignments ?? []);
    if (
      !domainAccess(
        'projects',
        { kind: 'session', userId: ctx.userId, orgId: ctx.orgId, assignments },
        permission,
        { orgId: ctx.orgId },
      ).allow
    )
      throw forbidden();
    return;
  }
  const { requireOrg, requireProject, requireTask } = await import('./domain/access');
  if (
    permission === 'project:read' ||
    permission === 'project:manage_members' ||
    permission === 'project:delete' ||
    permission === 'project:update' ||
    permission === 'task:create' ||
    permission === 'task:update' ||
    permission === 'task:delete'
  ) {
    const ref = input as Record<string, unknown> | undefined;
    if (typeof ref?.key === 'string') await requireProject(ctx, projectRef(ref.key), permission);
    else if (typeof ref?.projectId === 'string') await requireProject(ctx, { id: ref.projectId }, permission);
    else if (typeof ref?.parentTaskId === 'string' && permission === 'task:create')
      await requireTask(ctx, ref.parentTaskId, permission);
    else if (typeof ref?.taskId === 'string') await requireTask(ctx, ref.taskId, permission);
    else if (Array.isArray(ref?.taskIds) && ref.taskIds.length > 0) {
      for (const id of new Set<unknown>(ref.taskIds)) {
        if (typeof id !== 'string') throw forbidden();
        await requireTask(ctx, id, permission);
      }
    } else throw forbidden();
    return;
  }
  requireOrg(ctx, permission);
}

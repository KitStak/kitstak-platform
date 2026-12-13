import 'server-only';
import { authorize, getTemplate, type RoleAssignment } from '@kitstak/permissions';
import { assignmentOf } from '@kitstak/permissions/effective';
import { canSearch } from '@/lib/org-permissions';
import type { Module } from '@kitstak/entitlements';
import type { SearchContext } from './context';

export function searchRoles(ids: readonly string[]): RoleAssignment[] {
  return ids.flatMap((id) => {
    const template = getTemplate(id);
    return template ? [assignmentOf(template)] : [];
  });
}

/** runSearch dispatches only entitled sources. Record visibility remains in the source SQL. */
export function searchChecker(
  ctx: Pick<SearchContext, 'orgId' | 'userId' | 'orgRoleRaw'>,
  app: Module,
  assignments: readonly RoleAssignment[],
) {
  const { orgId, userId } = ctx;
  const who = {
    kind: 'session',
    orgId,
    userId,
    assignments: assignments.filter((a) => a.app === app),
  } as const;
  const allowed = !!orgId && !!userId && canSearch(ctx.orgRoleRaw, app);
  return (id: string | undefined) =>
    allowed && !!id && authorize(who, id, { orgId }, { entitlements: 'gated' }).allow;
}

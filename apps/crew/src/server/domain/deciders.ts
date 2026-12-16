/**
 * Who hears about a person's time off ask or a missed shift (docs/crew/SPEC.md 4.7, 4.8): the
 * supervisors of the person's site (a supervisor with no site list covers every site). When a site
 * has no supervisor, payroll, admins and owners with an explicit Crew role hear it; when there are
 * none of those either, the workspace owners and admins. Never the person themselves.
 */
import 'server-only';
import { usesCoreRoles, assignmentsByMember, unscopedAssignments } from '@kitstak/db/member-roles';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { member } from '@kitstak/db/schema';
import type { Executor } from '@/server/db';
import { memberRoles } from '@/server/db/schema';

export async function decidersFor(
  executor: Executor,
  orgId: string,
  siteId: string,
  exceptUserId: string | null,
): Promise<string[]> {
  if (usesCoreRoles('crew')) {
    const grants = await assignmentsByMember(executor, orgId, 'crew');
    const supervisors: string[] = [];
    const managers: string[] = [];
    for (const [userId, roles] of grants) {
      if (userId === exceptUserId) continue;
      const deciders = unscopedAssignments(roles, { site: [siteId] }).filter((a) =>
        a.permissions.includes('crew.time_off.decide'),
      );
      if (deciders.some((a) => a.role === 'crew.supervisor')) supervisors.push(userId);
      else if (deciders.length) managers.push(userId);
    }
    return supervisors.length ? supervisors : managers;
  }
  const rows = await executor
    .select({ userId: memberRoles.userId, role: memberRoles.role, siteIds: memberRoles.siteIds })
    .from(memberRoles)
    .where(
      and(
        eq(memberRoles.orgId, orgId),
        inArray(memberRoles.role, ['supervisor', 'payroll', 'admin', 'owner']),
        exceptUserId ? ne(memberRoles.userId, exceptUserId) : undefined,
      ),
    );
  const supervisors = rows.filter(
    (row) => row.role === 'supervisor' && (!row.siteIds || row.siteIds.includes(siteId)),
  );
  if (supervisors.length > 0) return [...new Set(supervisors.map((row) => row.userId))];
  const managers = rows.filter((row) => row.role !== 'supervisor');
  if (managers.length > 0) return [...new Set(managers.map((row) => row.userId))];
  const owners = await executor
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, orgId),
        sql`${member.role} IN ('owner', 'admin')`,
        exceptUserId ? ne(member.userId, exceptUserId) : undefined,
      ),
    );
  return [...new Set(owners.map((row) => row.userId))];
}

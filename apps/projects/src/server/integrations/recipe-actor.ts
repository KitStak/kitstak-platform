import 'server-only';
import { resolveAppAssignments, usesCoreRoles } from '@kitstak/db/member-roles';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { parseOrgRole } from '@/lib/permissions';
import { orgAllows } from '@/server/domain/authz';
import type { DomainContext } from '@/server/domain/_shared';
import { projectFeatureEnabled, orgSiblingLevel } from '@/server/entitlements';
import type { RecordTriggerKind } from '@/lib/record-trigger-types';

/** The caller may be a scheduler. Never inherit its authority or substitute another member. */
export async function recipeActor(
  ctx: DomainContext,
  trigger: { orgId: string; createdBy: string | null; kind: RecordTriggerKind },
): Promise<DomainContext | null> {
  const { orgId, createdBy: userId, kind } = trigger;
  if (!userId || ctx.orgId !== orgId) return null;
  if (!(await projectFeatureEnabled(orgId, 'projects.automations'))) return null;
  if (
    kind === 'crm_deal_won' &&
    (await orgSiblingLevel(orgId, 'projects', 'write', 'crm.projects.deal_won')) !== 'full'
  )
    return null;
  const result = await db.execute<{ role: string }>(
    sql`select role from core.member where organization_id=${orgId} and user_id=${userId} and role !~* '(^|,)\\s*deactivated:' limit 2`,
  );
  if (result.rows.length !== 1) return null;
  const orgRole = parseOrgRole(result.rows[0]?.role);
  const grants = usesCoreRoles('projects')
    ? { assignments: await resolveAppAssignments(db, { orgId, userId, app: 'projects' }, []) }
    : {};
  if (!orgRole || !orgAllows({ orgId, userId, ...grants }, orgRole, 'project:create')) return null;
  return {
    orgId,
    orgSlug: ctx.orgSlug,
    userId,
    userName: 'Automation',
    orgRole,
    ...grants,
    actorKind: 'automation',
    automationDepth: 1,
  };
}

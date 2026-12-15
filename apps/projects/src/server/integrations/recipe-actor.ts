import 'server-only';
import { integration } from '@kitstak/capabilities/registry';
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
  const source = kind === 'crm_deal_won' ? 'projects.crm.deals' : 'projects.inventory.availability';
  if ((await orgSiblingLevel(orgId, ...integration(source, 'write'))) !== 'full') return null;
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
  if (!orgRole || !orgAllows({ orgId, userId }, orgRole, 'project:create')) return null;
  return {
    orgId,
    orgSlug: ctx.orgSlug,
    userId,
    userName: 'Automation',
    orgRole,
    // Project and program access treats system actors as owners. A recipe
    // acts for its creator, even when the scheduler initiates the sweep.
    actorKind: 'user',
    automationDepth: 1,
  };
}

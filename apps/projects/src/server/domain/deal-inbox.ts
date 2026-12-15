import 'server-only';
import { dealFacts } from '@kitstak/db/crm-deal-facts';
import { crmRead, visibleBoards } from '@kitstak/db/crm-read';
import { getEntitlementsFresh, moduleAccess, type EntitlementsDb } from '@kitstak/entitlements';
import { deliverWorkflow } from '@kitstak/events';
import { DEAL_WON_WAKE } from '@kitstak/pm-bridge/types';
import { workflowStageWon } from '@kitstak/programs-engine/deal';
import { sql } from 'drizzle-orm';
import { parseOrgRole } from '@/lib/permissions';
import { db } from '@/server/db';
import { orgAllows } from './authz';

/** Transfer one receipt into the durable Projects inbox. The recipe sweep still
 * owns the project creation claim, including when a legacy wake races this one. */
export async function acceptDealWake(orgId: string) {
  if (
    !orgId ||
    process.env.KITSTAK_DEAL_WON_PREVIEW_ORG !== orgId ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return 'disabled';
  return deliverWorkflow(
    db,
    orgId,
    'deal.won.v1',
    'projects',
    async (tx, org, _, event) => {
      const plans = await getEntitlementsFresh(tx as unknown as EntitlementsDb, org);
      for (const access of [moduleAccess(plans.projects), moduleAccess(plans.crm)]) {
        if (access !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + access };
      }
      const blocked = (await tx.execute(sql`select 1 from core.capability_settings
      where org_id=${org} and not enabled and capability in
      ('projects.app','crm.app','projects.automations','projects.crm.deals','crm.projects.deal_won') limit 1`)) as {
        rows: unknown[];
      };
      if (blocked.rows.length) return { allow: false, layer: 'configuration', code: 'disabled' };
      const creators = (await tx.execute(sql`select m.user_id, m.role from pm.record_triggers t
      join core.member m on m.organization_id=t.org_id and m.user_id=t.created_by
      where t.org_id=${org} and t.kind='crm_deal_won' and t.enabled and t.deleted_at is null
      and not exists(select from core.member other where other.organization_id=m.organization_id
        and other.user_id=m.user_id and other.id<>m.id)
      for share of t,m`)) as { rows: { user_id: string; role: string }[] };
      for (const { user_id: userId, role } of creators.rows) {
        if (
          /(^|,)\s*deactivated:/.test(role) ||
          !orgAllows({ orgId: org, userId }, parseOrgRole(role), 'project:create')
        )
          continue;
        const item = (await tx.execute(sql`select label->>'id' as id, label->>'name' as name,
          case when jsonb_typeof(label->'isDone')='boolean' then (label->>'isDone')::boolean end as "isDone"
        from ${crmRead.items(org)} i
        join ${visibleBoards(org, userId)} b on b.id=i.board_id
        join ${crmRead.columns(org)} c on c.board_id=b.id and c.key='stage' and c.deleted_at is null
        cross join lateral jsonb_array_elements(case when jsonb_typeof(c.settings->'labels')='array'
          then c.settings->'labels' else '[]'::jsonb end) label
        where i.id=${event.entityId} and i.board_id=${event.payload.boardId} and i.org_id=${org}
        and label->>'id'=i.values #>> '{stage,labelId}'
        and i.archived_at is null and i.deleted_at is null and i.parent_item_id is null
        and b.kind='deals' and b.deleted_at is null and b.archived_at is null`)) as {
          rows: { id: string; name: string | null; isDone: boolean | null }[];
        };
        const [stage] = item.rows;
        if (!stage || item.rows.length !== 1 || !workflowStageWon(stage)) continue;
        const facts = await dealFacts(tx, org, event.entityId, userId);
        if (facts?.won && facts.boardKind === 'deal' && facts.coreCustomerId === event.payload.customerId)
          return { allow: true };
      }
      return { allow: false, layer: 'recipe', code: 'no_eligible_creator_or_deal' };
    },
    async (tx, event) => {
      await tx.execute(sql`insert into pm.integration_events
      (id,org_id,source,kind,target_type,target_id,payload) values
      (${event.eventId},${orgId},'crm','record_status_changed','crm_item',${event.entityId},
      ${JSON.stringify({ wake: DEAL_WON_WAKE })}::jsonb)`);
    },
  );
}

import { holds, resolveAppAssignments, templateAssignment, unscopedAssignments } from './member-roles';
import { singleAccountId } from './crm-read';
import { sql } from 'drizzle-orm';
import { queryFirst, type Executor } from './programs/executor';

export const salesWorkflows = ['crm.quotes.projects', 'crm.wms.order_request'] as const;
type Workflow = (typeof salesWorkflows)[number];

/** Never inherit opt-in from a billing override, seat, or missing setting. */
export async function salesEnabled(db: Executor, org: string, capability: Workflow) {
  await db.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${org + capability}, 0))`);
  const row = await queryFirst<{ enabled: boolean }>(
    db,
    sql`select enabled from core.capability_settings where org_id=${org} and capability=${capability}`,
  );
  return row?.enabled === true;
}

/** Portal additionally checks core.org.update. A stale form cannot edit a different workspace. */
export async function setSalesWorkflow(
  db: Executor,
  org: string,
  user: string,
  capability: Workflow,
  enabled: boolean,
) {
  if (!salesWorkflows.includes(capability) || typeof enabled !== 'boolean') throw Error('Invalid workflow');
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${org + capability}, 0))`);
    const owner = await queryFirst(
      tx,
      sql`select id from core.member where organization_id=${org} and user_id=${user}
       and role ~ '(^|,)[[:space:]]*owner[[:space:]]*(,|$)' and role !~* '(^|,)[[:space:]]*deactivated:' for share`,
    );
    if (!owner) throw Error('Only an active owner can change workflows');
    await tx.execute(sql`with changed as (
      insert into core.capability_settings(org_id,capability,enabled) values (${org},${capability},${enabled})
      on conflict (org_id,capability) do update set enabled=excluded.enabled
      where core.capability_settings.enabled is distinct from excluded.enabled returning capability,enabled)
      insert into core.billing_audit_log(org_id,actor_user_id,actor_label,action,summary,data)
      select ${org},${user},'Organization owner','sales.workflow.changed',
      case when enabled then 'Enabled a sales workflow' else 'Disabled a sales workflow' end,
      jsonb_build_object('capability',capability,'enabled',enabled) from changed`);
  });
}

/** Revalidate the signed-in approver and active deal/account/customer under the same locks as creation.
 * The Projects role cannot select the approved price or the Ledger estimate. */
export async function approvedProjectSource(db: Executor, org: string, user: string, quote: string) {
  const member = await queryFirst<{ role: string }>(
    db,
    sql`select role from core.member where organization_id=${org} and user_id=${user}
     and role ~ '(^|,)[[:space:]]*(owner|admin)[[:space:]]*(,|$)' and role !~* '(^|,)[[:space:]]*deactivated:' for share`,
  );
  if (!member) return null;
  const fallback = member.role
    .split(',')
    .flatMap((role) => templateAssignment('crm', 'crm.' + role.trim()) ?? []);
  const assignments = unscopedAssignments(
    await resolveAppAssignments(db, { orgId: org, userId: user, app: 'crm' }, fallback),
  );
  if (!holds({ assignments }, 'crm.items.write') || !holds({ assignments }, 'crm.boards.read_all'))
    return null;
  const row = await queryFirst<{
    title: string;
    deal_id: string;
    customer_id: string;
    customer: string;
    revision: string;
  }>(
    db,
    sql`select q.title,q.deal_id,q.customer_id,c.name as customer,
      encode(sha256(convert_to(jsonb_build_array(q.title,extract(epoch from q.approved_at),q.deal_id,q.customer_id,c.version,d.values,extract(epoch from d.updated_at),a.id,extract(epoch from a.updated_at))::text,'UTF8')),'hex') as revision
    from crm.commercial_quotes q
    join crm.items d on d.org_id=q.org_id and d.id=q.deal_id
    join crm.boards b on b.org_id=q.org_id and b.id=d.board_id and b.kind='deals'
    join crm.items a on a.org_id=q.org_id and a.id::text=${singleAccountId(sql`d.values`)}
    join crm.boards ab on ab.org_id=q.org_id and ab.id=a.board_id and ab.kind='accounts'
    join crm.customer_links l on l.org_id=q.org_id and l.board_id=a.board_id and l.item_id=a.id and l.core_customer_id=q.customer_id
    join core.customers c on c.org_id=q.org_id and c.id=q.customer_id
    where q.org_id=${org} and q.id=${quote} and q.approved_by=${user}
      and c.status='Active' and c.deleted_at is null
      and d.parent_item_id is null and d.deleted_at is null and d.archived_at is null
      and a.parent_item_id is null and a.deleted_at is null and a.archived_at is null
      and b.archived_at is null and b.deleted_at is null and ab.archived_at is null and ab.deleted_at is null
    for share of q,d,a,l,c`,
  );
  return row ?? null;
}

import type { PoolClient } from 'pg';

/**
 * For the trusted identity worker, inside its tenant transaction. Both explicit
 * edges must agree. Never attach by name or replace a project choice.
 */
export async function completeProgramCustomers(client: Pick<PoolClient, 'query'>, orgId: string) {
  const ready = await client.query(
    "select to_regclass('pm.projects') is not null and to_regclass('crm.customer_links') is not null as ready",
  );
  if (!ready.rows[0]?.ready) return 0;
  const result = await client.query(
    `
with graph as materialized (
 select * from core.link_graph($1::uuid) where relation='belongs_to'
), account as (
 select from_id,(array_agg(to_id))[1] as account_id from graph
 where from_type='pm_program' and to_type='crm_account'
 group by from_id having count(*)=1
), binding as (
 select l.item_id,l.core_customer_id customer_id,l.board_id
 from crm.customer_links l
 join graph g on g.from_type='core_customer' and g.from_id=l.core_customer_id
 and g.to_type='crm_account' and g.to_id=l.item_id
 where l.org_id=$1::uuid
), eligible as (
 select p.id,p.org_id,c.id customer_id
 from pm.projects p
 join account a on a.from_id=p.id
 join binding b on b.item_id=a.account_id
 join crm.items i on i.id=b.item_id and i.board_id=b.board_id and i.org_id=p.org_id
 join crm.boards board on board.id=i.board_id and board.org_id=p.org_id
 join core.customers c on c.id=b.customer_id and c.org_id=p.org_id
 where p.org_id=$1::uuid and p.kind='program' and p.crm_customer_id is null
 and p.deleted_at is null and p.archived_at is null and board.kind='accounts' and board.deleted_at is null
 and i.parent_item_id is null and i.deleted_at is null and i.archived_at is null and c.deleted_at is null
 and not exists (select from graph r where r.from_type='pm_program'
 and r.from_id=p.id and r.to_type='core_customer' and r.relation='belongs_to')
 for update of p
), assigned as (
 update pm.projects p set crm_customer_id=e.customer_id,updated_at=now() from eligible e
 where p.id=e.id and p.org_id=e.org_id and p.crm_customer_id is null
 returning p.id,p.org_id,p.crm_customer_id
)
insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation,meta)
select org_id,'pm_program',id::text,'core_customer',crm_customer_id::text,'belongs_to',
 '{"source":"verified_account_link"}'::jsonb from assigned
`,
    [orgId],
  );
  return result.rowCount ?? 0;
}

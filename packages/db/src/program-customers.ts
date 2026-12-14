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
with account as (
 select from_id,min(to_id) as account_id from core.record_links
 where org_id=$1::uuid and from_type='pm_program' and relation='belongs_to' and to_type='crm_account'
 group by from_id having count(*)=1
), binding as (
 select item_id,min(core_customer_id::text)::uuid customer_id,min(board_id::text)::uuid board_id
 from crm.customer_links where org_id=$1::uuid group by item_id having count(*)=1
), eligible as (
 select p.id,p.org_id,c.id customer_id
 from pm.projects p
 join account a on a.from_id=p.id::text
 join binding b on b.item_id::text=a.account_id
 join crm.items i on i.id=b.item_id and i.board_id=b.board_id and i.org_id=p.org_id
 join crm.boards board on board.id=i.board_id and board.org_id=p.org_id
 join core.customers c on c.id=b.customer_id and c.org_id=p.org_id
 where p.org_id=$1::uuid and p.kind='program' and p.crm_customer_id is null
 and p.deleted_at is null and p.archived_at is null and board.kind='accounts' and board.deleted_at is null
 and i.parent_item_id is null and i.deleted_at is null and i.archived_at is null and c.deleted_at is null
 and not exists (select from core.record_links r where r.org_id=p.org_id and r.from_type='pm_program'
 and r.from_id=p.id::text and r.to_type='core_customer' and r.relation='belongs_to')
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

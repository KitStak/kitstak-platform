import { sql } from 'drizzle-orm';

/**
 * CRM read contract for sibling servers. Only the projected fields can leave CRM.
 * Scope each relation independently, including linked accounts referenced by JSON IDs.
 * Callers must still check app access, permissions and any board visibility rules.
 */
export const crmRead = {
  accountRows: (orgId: string) =>
    sql`(select id,org_id,board_id,parent_item_id,name,updated_at,archived_at,deleted_at from crm.items where org_id=${orgId}::uuid)`,
  accountBoards: (orgId: string) =>
    sql`(select id,org_id,kind,deleted_at from crm.boards where org_id=${orgId}::uuid)`,
  items: (orgId: string) =>
    sql`(select id,org_id,board_id,group_id,parent_item_id,name,values,created_at,updated_at,archived_at,deleted_at from crm.items where org_id = ${orgId}::uuid)`,
  boards: (orgId: string) =>
    sql`(select id,org_id,workspace_id,name,kind,privacy,settings,archived_at,deleted_at,created_at,updated_at,created_by from crm.boards where org_id = ${orgId}::uuid)`,
  columns: (orgId: string) =>
    sql`(select id,org_id,board_id,key,title,type,settings,position,deleted_at from crm.columns where org_id = ${orgId}::uuid)`,
  customer_links: (orgId: string) =>
    sql`(select org_id,board_id,item_id,core_customer_id from crm.customer_links where org_id = ${orgId}::uuid)`,
  groups: (orgId: string) =>
    sql`(select id,org_id,board_id,title,deleted_at,archived_at from crm.groups where org_id = ${orgId}::uuid)`,
  board_members: (orgId: string) =>
    sql`(select org_id,board_id,user_id,role from crm.board_members where org_id = ${orgId}::uuid)`,
  workspaces: (orgId: string) =>
    sql`(select id,org_id,kind,name,deleted_at from crm.workspaces where org_id = ${orgId}::uuid)`,
  workspace_members: (orgId: string) =>
    sql`(select org_id,workspace_id,user_id,role from crm.workspace_members where org_id = ${orgId}::uuid)`,
  updates: (orgId: string) =>
    sql`(select id,org_id,item_id,board_id,author_id,body_text,created_at,deleted_at,parent_update_id from crm.updates where org_id = ${orgId}::uuid)`,
};

/** No positional guesses when a deal has multiple or malformed account references. */
export function singleAccountId(values: ReturnType<typeof sql>) {
  return sql`(case when jsonb_typeof(${values} #> '{account,itemIds}')='array' then
    case when jsonb_array_length(${values} #> '{account,itemIds}')=1 then ${values} #>> '{account,itemIds,0}' end end)`;
}

/** Resolve references only against live top-level accounts in this organization. */
export function liveAccounts(orgId: string) {
  return sql`(select ac.id,ac.board_id,ac.org_id,ac.name from ${crmRead.accountRows(orgId)} ac
    join ${crmRead.boards(orgId)} ab on ab.id=ac.board_id and ab.org_id=ac.org_id
    where ac.deleted_at is null and ac.archived_at is null and ac.parent_item_id is null
      and ab.kind::text='accounts' and ab.deleted_at is null and ab.archived_at is null)`;
}

export function dealAccount(orgId: string, values: ReturnType<typeof sql>) {
  return sql`(select candidate.* from ${liveAccounts(orgId)} candidate
    where candidate.id::text=${singleAccountId(values)})`;
}

export function linkedCustomer(orgId: string, item: ReturnType<typeof sql>, board: ReturnType<typeof sql>) {
  return sql`(select min(cl.core_customer_id::text) from ${crmRead.customer_links(orgId)} cl
    where cl.item_id=${item} and cl.board_id=${board} having count(distinct cl.core_customer_id)=1)`;
}

/** Round decimal amounts before crossing into JS. Reject overflow and malformed inputs. */
export function dealCents(values: ReturnType<typeof sql>) {
  const amount = sql`(${values} #>> '{deal_value,amount}')`;
  const cents = sql`round(${amount}::numeric * 100)`;
  return sql`case when ${amount} ~ '^-?[0-9]{1,32}([.][0-9]{1,32})?$'
    then case when abs(${cents})<=9007199254740991 then ${cents}::bigint::text end end`;
}

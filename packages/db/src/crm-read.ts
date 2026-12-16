import { sql } from 'drizzle-orm';
import { isUuid, queryRows, sqlUuidList, type Executor } from './programs/executor';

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

export interface CrmDealSummary {
  readonly id: string;
  readonly name: string;
  readonly boardId: string;
  readonly stage: string | null;
  readonly won: boolean;
  /** Stage is a closed, not won stage (lost, dead, disqualified). */
  readonly lost: boolean;
  readonly valueCents: number | null;
  readonly currency: string;
  readonly closeDate: string | null;
  readonly accountItemId: string | null;
  readonly accountName: string | null;
  readonly coreCustomerId: string | null;
}

export interface CrmAccountSummary {
  readonly id: string;
  readonly name: string;
  readonly boardId: string;
  readonly health: string | null;
  readonly coreCustomerId: string | null;
}

const LOST = /\blost\b|closed[\s_-]?lost|\bdead\b|\bdisqualified\b/i;

interface DealRow {
  id: string;
  name: string;
  board_id: string;
  stage_id: string | null;
  stage_name: string | null;
  won: boolean | null;
  value_cents: string | null;
  currency: string | null;
  close_date: string | null;
  account_item_id: string | null;
  account_name: string | null;
  core_customer_id: string | null;
}

/** The stage label object of deal `i` on its own board. */
const STAGE_LABEL = (orgId: string) => sql`(select l from ${crmRead.columns(orgId)} c,
    jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array' then c.settings -> 'labels' else '[]'::jsonb end) l
   where c.board_id = i.board_id and c.key = 'stage' and c.deleted_at is null and l ->> 'id' = i.values #>> '{stage,labelId}' limit 1)`;

export type DealSelection =
  | { kind: 'ids'; ids: readonly string[] }
  | { kind: 'won'; sinceDays?: number; limit?: number }
  | { kind: 'search'; query: string; limit: number };

/** Board summaries follow CRM dashboard rules. Only an explicit done label wins,
 * unlike the legacy name fallback used for program rate prefills. */
export async function readDealSummaries(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  hasLinks: boolean,
  selection: DealSelection,
): Promise<CrmDealSummary[]> {
  const ids = selection.kind === 'ids' ? [...new Set(selection.ids.filter(isUuid))] : [];
  if (selection.kind === 'ids' && !ids.length) return [];
  const text = selection.kind === 'search' ? selection.query.trim().slice(0, 80) : '';
  const since =
    selection.kind === 'won' && selection.sinceDays
      ? sql`and (d.close_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or d.close_date::date >= current_date - ${selection.sinceDays}::int)`
      : sql``;
  const where =
    selection.kind === 'ids'
      ? sql`i.id in ${sqlUuidList(ids)}`
      : text
        ? sql`(i.name ilike ${`%${text}%`} or a.name ilike ${`%${text}%`})`
        : sql`true`;
  const won = sql`coalesce(d.label ->> 'isDone', 'false') = 'true'`;
  const order =
    selection.kind === 'ids'
      ? sql`d.name`
      : sql`${selection.kind === 'search' ? sql`(${won}) desc,` : sql``} d.close_date desc nulls last, d.updated_at desc`;
  const limit =
    selection.kind === 'ids'
      ? ids.length
      : selection.kind === 'won'
        ? Math.min(selection.limit ?? 50, 500)
        : Math.min(selection.limit, 50);
  const customer = hasLinks
    ? sql`(select cl.core_customer_id::text from ${crmRead.customer_links(orgId)} cl where cl.item_id = a.id limit 1)`
    : sql`null::text`;
  const found = await queryRows<DealRow>(
    db,
    sql`select d.*, d.label ->> 'name' as stage_name, ${won} as won
          from (
            select i.id::text as id, i.name, i.board_id::text as board_id, i.values #>> '{stage,labelId}' as stage_id, ${STAGE_LABEL(orgId)} as label,
                   case when (i.values #>> '{deal_value,amount}') ~ '^-?[0-9]+(\\.[0-9]+)?$' then round((i.values #>> '{deal_value,amount}')::numeric * 100)::bigint::text end as value_cents,
                   i.values #>> '{deal_value,currency}' as currency,
                   left(i.values #>> '{close_date,date}', 10) as close_date,
                   i.values #>> '{account,itemIds,0}' as account_item_id,
                   a.name as account_name,
                   ${customer} as core_customer_id,
                   i.updated_at
              from ${crmRead.items(orgId)} i
              join ${crmRead.boards(orgId)} b on b.id = i.board_id
              left join ${crmRead.items(orgId)} a on a.id::text = i.values #>> '{account,itemIds,0}' and a.org_id = i.org_id and a.deleted_at is null
             where i.org_id = ${orgId} and b.kind::text = 'deals'
               and b.deleted_at is null and b.archived_at is null
               and i.deleted_at is null and i.archived_at is null and i.parent_item_id is null
               and ${where}
          ) d
         ${selection.kind === 'won' ? sql`where ${won} ${since}` : sql``}
         order by ${order}
         limit ${limit}`,
  );
  return found.map((row) => {
    const cents = row.value_cents === null ? null : Number(row.value_cents);
    const won = row.won === true;
    return {
      id: row.id,
      name: row.name,
      boardId: row.board_id,
      stage: row.stage_name ?? row.stage_id,
      won,
      lost: !won && LOST.test(`${row.stage_id ?? ''} ${row.stage_name ?? ''}`),
      valueCents: cents !== null && Number.isSafeInteger(cents) ? cents : null,
      currency: row.currency || 'USD',
      closeDate: row.close_date && /^\d{4}-\d{2}-\d{2}$/.test(row.close_date) ? row.close_date : null,
      accountItemId: row.account_item_id && isUuid(row.account_item_id) ? row.account_item_id : null,
      accountName: row.account_name,
      coreCustomerId: row.core_customer_id,
    };
  });
}

export async function readAccountSummaries(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  hasLinks: boolean,
  ids: readonly string[],
): Promise<CrmAccountSummary[]> {
  const clean = [...new Set(ids.filter(isUuid))];
  if (!clean.length) return [];
  const customer = hasLinks
    ? sql`(select cl.core_customer_id::text from ${crmRead.customer_links(orgId)} cl where cl.item_id = i.id limit 1)`
    : sql`null::text`;
  const found = await queryRows<{
    id: string;
    name: string;
    board_id: string;
    health: string | null;
    core_customer_id: string | null;
  }>(
    db,
    sql`select i.id::text as id, i.name, i.board_id::text as board_id, ${customer} as core_customer_id,
                 (select l ->> 'name' from ${crmRead.columns(orgId)} c,
                    jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array' then c.settings -> 'labels' else '[]'::jsonb end) l
                   where c.board_id = i.board_id and c.key = 'health' and c.deleted_at is null and l ->> 'id' = i.values #>> '{health,labelId}' limit 1) as health
            from ${crmRead.items(orgId)} i
           where i.org_id = ${orgId} and i.deleted_at is null and i.id in ${sqlUuidList(clean)}`,
  );
  return found.map((row) => ({
    id: row.id,
    name: row.name,
    boardId: row.board_id,
    health: row.health,
    coreCustomerId: row.core_customer_id,
  }));
}

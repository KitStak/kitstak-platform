import { sql, type SQL } from 'drizzle-orm';
import { isLostStage, LOST_STAGE_SQL } from '@kitstak/programs-engine/deal';
import { isUuid, queryRows, sqlUuidList, type Executor } from './programs/executor';

/**
 * CRM read contract for sibling servers. Only the projected fields can leave CRM.
 * Scope each relation independently, including linked accounts referenced by JSON IDs.
 * Callers must still check app access, permissions and any board visibility rules.
 */
export const crmRead = {
  accountRows: (orgId: string) =>
    sql`(select id,org_id,board_id,parent_item_id,name,updated_at,archived_at,deleted_at from crm.items where org_id=${orgId}::uuid)`,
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

export type CrmBoardRole = 'owner' | 'admin' | 'member' | 'viewer' | 'guest';

const BOARD_ROLE_RANK: Readonly<Record<CrmBoardRole, number>> = {
  owner: 5,
  admin: 4,
  member: 3,
  viewer: 2,
  guest: 1,
};

/** Who is reading CRM rows from a sibling server, for the board rule (AZ-03, F-137). */
export interface CrmBoardViewer {
  readonly orgId: string;
  readonly userId: string;
  readonly role: CrmBoardRole;
  /** Every board of the organization: an owner or admin who holds `crm.boards.read_all`. */
  readonly readAll: boolean;
  /** Holds `crm.boards.read`: may be shown a board's name. */
  readonly boards: boolean;
  /** Holds `crm.items.read`: may be shown an item. */
  readonly items: boolean;
  /** Holds `crm.items.write`. A board can still be view only for them (`crmWritableBoards`). */
  readonly writes: boolean;
}

/**
 * The inputs of the board rule for one person. With Core roles the role comes from the CRM templates
 * the person holds across the whole app; a person with custom roles only reads as a guest and needs
 * an explicit board relationship. Without Core roles it is the organization role.
 */
export function crmBoardViewer(input: {
  readonly orgId: string;
  readonly userId: string;
  readonly membership: CrmBoardRole;
  readonly coreRoles: boolean;
  readonly assignments: readonly {
    readonly role: string;
    readonly permissions: readonly unknown[];
    readonly scopes?: Readonly<Record<string, unknown>>;
  }[];
  readonly can: (permission: string) => boolean;
}): CrmBoardViewer {
  let role: CrmBoardRole = input.membership;
  if (input.coreRoles) {
    let best: CrmBoardRole | null = null;
    for (const grant of input.assignments) {
      if (!grant.permissions.length) continue;
      if (!Object.values(grant.scopes ?? {}).every((scope) => scope === 'all')) continue;
      const name = grant.role.replace(/^crm\./, '') as CrmBoardRole;
      if (!Object.hasOwn(BOARD_ROLE_RANK, name)) continue;
      if (!best || BOARD_ROLE_RANK[name] > BOARD_ROLE_RANK[best]) best = name;
    }
    role = best ?? 'guest';
  }
  return {
    orgId: input.orgId,
    userId: input.userId,
    role,
    readAll: (role === 'owner' || role === 'admin') && input.can('crm.boards.read_all'),
    boards: input.can('crm.boards.read'),
    items: input.can('crm.items.read'),
    writes: input.can('crm.items.write'),
  };
}

/**
 * WHERE fragment for the boards (alias `b`) a person can see. It is the CRM's own rule
 * (`visibleBoardsPredicate` in apps/crm/src/server/services/access.ts) written in SQL for sibling
 * servers, and the one copy they share:
 *   - read all: every board of the organization;
 *   - guests: only boards they are a member of;
 *   - everyone else: boards they are a member of, or main boards in a workspace that is open or
 *     that they belong to.
 */
export function crmVisibleBoards(viewer: Pick<CrmBoardViewer, 'orgId' | 'userId' | 'role' | 'readAll'>): SQL {
  const { orgId, userId } = viewer;
  const base = sql`b.org_id = ${orgId}::uuid and b.deleted_at is null`;
  if (viewer.readAll) return base;
  const boardMember = sql`exists (select 1 from ${crmRead.board_members(orgId)} bm where bm.board_id = b.id and bm.org_id = b.org_id and bm.user_id = ${userId}::uuid)`;
  if (viewer.role === 'guest') return sql`${base} and ${boardMember}`;
  const workspaceVisible = sql`exists (
    select 1 from ${crmRead.workspaces(orgId)} w
     where w.id = b.workspace_id and w.org_id = b.org_id
       and (w.kind = 'open' or exists (select 1 from ${crmRead.workspace_members(orgId)} wm where wm.workspace_id = w.id and wm.org_id = w.org_id and wm.user_id = ${userId}::uuid)))`;
  return sql`${base} and (${boardMember} or (b.privacy = 'main' and ${workspaceVisible}))`;
}

/**
 * May this person change items on a board they can see? The CRM's own rule, called by the CRM
 * (`canWrite` in apps/crm/src/server/services/access.ts) and by sibling servers that write to an account.
 * `boardRole` is the person's row in `crm.board_members`, null without one. It comes on top of
 * the `crm.items.write` permission.
 */
export function crmBoardAllowsWrite(who: { readonly admin: boolean; readonly boardRole: string | null }) {
  return who.admin || who.boardRole !== 'viewer';
}

/** `crmBoardAllowsWrite` as a WHERE fragment (alias `b`), with the item right. Add it to the boards they can see. */
export function crmWritableBoards(viewer: CrmBoardViewer): SQL {
  if (!viewer.items || !viewer.writes) return sql`false`;
  if (viewer.readAll) return sql`true`;
  return sql`not exists (select 1 from ${crmRead.board_members(viewer.orgId)} bv
    where bv.board_id = b.id and bv.user_id = ${viewer.userId}::uuid and bv.role = 'viewer')`;
}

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

/** Is this stage label (jsonb) a won stage? Marked done, and not a lost stage by its id or name (F-254). */
export const wonLabel = (label: SQL): SQL =>
  sql`(coalesce(${label} ->> 'isDone', 'false') = 'true' and concat_ws(' ', ${label} ->> 'id', ${label} ->> 'name') !~* ${LOST_STAGE_SQL})`;

/** The stage label object of deal `i` on its own board. */
const STAGE_LABEL = (orgId: string) => sql`(select l from ${crmRead.columns(orgId)} c,
    jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array' then c.settings -> 'labels' else '[]'::jsonb end) l
   where c.board_id = i.board_id and c.key = 'stage' and c.deleted_at is null and l ->> 'id' = i.values #>> '{stage,labelId}' limit 1)`;

export type DealSelection =
  | { kind: 'ids'; ids: readonly string[] }
  | { kind: 'won'; sinceDays?: number; limit?: number }
  | { kind: 'search'; query: string; limit: number };

/** Join condition for a deal's account `a`: on a board that `visible` (over alias `b`) lets through. */
export const visibleAccount = (orgId: string, visible: SQL): SQL =>
  sql` and exists (select 1 from ${crmRead.boards(orgId)} b where b.id = a.board_id and ${visible})`;

/** An account that is gone, or that the reader may not see, is left off the deal, its id included.
 * Board summaries follow CRM dashboard rules. Only an explicit done label wins,
 * unlike the legacy name fallback used for program rate prefills. */
export async function readDealSummaries(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  hasLinks: boolean,
  selection: DealSelection,
  /** Boards (alias `b`) the reader may be shown (`crmVisibleItems`). Without it, every board. */
  visible?: SQL,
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
  const won = wonLabel(sql`d.label`);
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
                   a.id::text as account_item_id,
                   a.name as account_name,
                   ${customer} as core_customer_id,
                   i.updated_at
              from ${crmRead.items(orgId)} i
              join ${crmRead.boards(orgId)} b on b.id = i.board_id
              left join ${crmRead.items(orgId)} a on a.id::text = ${singleAccountId(sql`i.values`)} and a.org_id = i.org_id and a.deleted_at is null and a.archived_at is null${visible ? visibleAccount(orgId, visible) : sql``}
             where i.org_id = ${orgId} and b.kind::text = 'deals'
               and b.deleted_at is null and b.archived_at is null
               and i.deleted_at is null and i.archived_at is null and i.parent_item_id is null
               and ${where} and ${visible ?? sql`true`}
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
      lost: !won && isLostStage({ id: row.stage_id, name: row.stage_name }),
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
  /** Boards (alias `b`) the reader may be shown (`crmVisibleItems`). Without it, every board. */
  visible?: SQL,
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
           where i.org_id = ${orgId} and i.deleted_at is null and i.id in ${sqlUuidList(clean)}
             ${visible ? sql`and exists (select 1 from ${crmRead.boards(orgId)} b where b.id = i.board_id and ${visible})` : sql``}`,
  );
  return found.map((row) => ({
    id: row.id,
    name: row.name,
    boardId: row.board_id,
    health: row.health,
    coreCustomerId: row.core_customer_id,
  }));
}

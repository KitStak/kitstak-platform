/**
 * What the customer panel reads in Projects. Each section read runs only after `resolvePanel` kept the section
 * for this person (`./customer.ts`). Projects has no bridge to CRM or the warehouse yet, so their sections read
 * the shared database through the scoped read contracts (`crmRead`, the organization's own warehouse schema).
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { SectionContent } from '@kitstak/capabilities/entity-panel';
import { crmRead } from '@kitstak/db/crm-read';
import { wmsTable } from '@kitstak/db/wms-tenants';
import { getTemplate, type RoleAssignment } from '@kitstak/permissions';
import { PROJECT_ROLES, type ProjectRole } from '@/lib/constants';
import { formatMoney } from '@/lib/money';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import { listProjects } from '@/server/domain/projects';
import { recentOrderLine, warehouseFacts } from '@/features/integrations/warehouse-facts';
import { crmItemUrl } from '../crm';
import { customerWarehouse } from '../customer360';
import { tableExists, wmsTenantSchemaFor } from '../detect';
import type { CrmReach } from './viewer';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOST = /\blost\b|closed[\s_-]?lost|\bdead\b|\bdisqualified\b/i;

export interface CustomerRow extends Record<string, unknown> {
  id: string;
  org_id: string;
  code: string;
  name: string;
  status: string;
  contact_name: string | null;
  contact_email: string | null;
}

export const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');

/** Boards (alias `b`) the person reaches in CRM, by the same rule as the CRM board list. */
export function visibleBoards(orgId: string, userId: string, reach: CrmReach): SQL {
  const base = sql`b.org_id = ${orgId}::uuid and b.deleted_at is null and b.archived_at is null`;
  if (reach === 'all') return base;
  const onBoard = sql`exists (select 1 from ${crmRead.board_members(orgId)} bm
    where bm.board_id = b.id and bm.org_id = b.org_id and bm.user_id = ${userId}::uuid)`;
  if (reach === 'guest') return sql`${base} and ${onBoard}`;
  const inWorkspace = sql`exists (select 1 from ${crmRead.workspaces(orgId)} w
    where w.id = b.workspace_id and w.org_id = b.org_id
      and (w.kind = 'open' or exists (select 1 from ${crmRead.workspace_members(orgId)} wm
            where wm.workspace_id = w.id and wm.org_id = w.org_id and wm.user_id = ${userId}::uuid)))`;
  return sql`${base} and (${onBoard} or (b.privacy = 'main' and ${inWorkspace}))`;
}

interface DealRow extends Record<string, unknown> {
  id: string;
  board_id: string;
  name: string;
  amount: string | null;
  currency: string | null;
  stage_id: string | null;
  stage: string | null;
  won: boolean | null;
}

/** The customer's CRM account and its deals, on boards this person reaches. Null when CRM has no account for them. */
export async function crmSection(
  ctx: DomainContext,
  customerId: string,
  reach: CrmReach,
): Promise<SectionContent | null> {
  if (!(await tableExists('crm.customer_links'))) return null;
  const visible = visibleBoards(ctx.orgId, ctx.userId, reach);
  const accounts = await db.execute<{ id: string; board_id: string; name: string }>(sql`
    select a.id::text as id, a.board_id::text as board_id, a.name
      from ${crmRead.customer_links(ctx.orgId)} l
      join ${crmRead.items(ctx.orgId)} a on a.id = l.item_id and a.deleted_at is null and a.archived_at is null
      join ${crmRead.boards(ctx.orgId)} b on b.id = a.board_id
     where l.core_customer_id = ${customerId}::uuid and ${visible}
     limit 1`);
  const account = accounts.rows[0];
  if (!account) return null;
  const stage = sql`(select l from ${crmRead.columns(ctx.orgId)} c,
      jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array' then c.settings -> 'labels' else '[]'::jsonb end) l
     where c.board_id = i.board_id and c.key = 'stage' and c.deleted_at is null and l ->> 'id' = i.values #>> '{stage,labelId}' limit 1)`;
  const deals = (
    await db.execute<DealRow>(sql`
      select d.id, d.board_id, d.name, d.amount, d.currency, d.stage_id,
             d.label ->> 'name' as stage, coalesce(d.label ->> 'isDone', 'false') = 'true' as won
        from (
          select i.id::text as id, i.board_id::text as board_id, i.name, i.updated_at,
                 i.values #>> '{deal_value,amount}' as amount, i.values #>> '{deal_value,currency}' as currency,
                 i.values #>> '{stage,labelId}' as stage_id, ${stage} as label
            from ${crmRead.items(ctx.orgId)} i
            join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id
           where b.kind::text = 'deals' and i.deleted_at is null and i.archived_at is null
             and i.parent_item_id is null and (i.values -> 'account' -> 'itemIds') ? ${account.id}
             and ${visible}
        ) d
       order by d.updated_at desc
       limit 12`)
  ).rows.map((row) => {
    const amount = row.amount && /^-?\d+(\.\d+)?$/.test(row.amount) ? Number(row.amount) : null;
    const won = row.won === true;
    const lost = !won && LOST.test(`${row.stage_id ?? ''} ${row.stage ?? ''}`);
    return { ...row, amount, won, open: !won && !lost };
  });
  const currency = deals.find((deal) => deal.currency)?.currency ?? 'USD';
  const sum = (rows: typeof deals) => rows.reduce((total, deal) => total + (deal.amount ?? 0), 0);
  const open = deals.filter((deal) => deal.open);
  const won = deals.filter((deal) => deal.won);
  const href = crmItemUrl(ctx.orgSlug, account.board_id, account.id);
  return {
    href,
    facts: [
      { label: 'Account', value: account.name, href },
      ...(open.length
        ? [
            { label: 'Open deals', value: String(open.length) },
            { label: 'Open pipeline', value: formatMoney(sum(open), currency) },
          ]
        : []),
      ...(won.length ? [{ label: 'Won', value: formatMoney(sum(won), currency) }] : []),
    ],
    rows: deals.slice(0, 5).map((deal) => ({
      id: deal.id,
      title: deal.name,
      detail: [deal.stage, deal.amount === null ? null : formatMoney(deal.amount, deal.currency ?? currency)]
        .filter(Boolean)
        .join(' · '),
      href: crmItemUrl(ctx.orgSlug, deal.board_id, deal.id),
    })),
  };
}

/** What of the warehouse the person may see for this client, each by its own WMS permission. */
export interface WarehouseReach {
  /** `wms.shipment_orders.view`: order counts, exceptions and the newest orders. */
  readonly orders: boolean;
  /** `wms.purchase_orders.view`: receipts and received SKUs. */
  readonly receipts: boolean;
}

const ORDER_FACTS: ReadonlySet<string> = new Set(['open-orders', 'shipped', 'exceptions']);

/**
 * The customer's warehouse numbers and newest orders, each only with the WMS permission that shows it in the
 * warehouse. Carrier cost is never shown here.
 */
export async function wmsSection(
  ctx: DomainContext,
  customer: CustomerRow,
  may: WarehouseReach,
): Promise<SectionContent | null> {
  const wms = await customerWarehouse(
    ctx,
    { id: customer.id, code: customer.code },
    { recentOrders: may.orders },
  );
  if (!wms) return null;
  return {
    href: wms.clientUrl,
    facts: warehouseFacts(wms)
      .filter((fact) => (ORDER_FACTS.has(fact.id) ? may.orders : may.receipts))
      .map((fact) => ({ label: fact.label, value: String(fact.value), href: fact.href })),
    rows: (may.orders ? wms.recentOrders : []).map((order) => {
      const line = recentOrderLine(order);
      return {
        id: order.id,
        title: order.code,
        detail: [label(order.status), line.carrier, line.tracking?.number].filter(Boolean).join(' · '),
        href: order.url,
      };
    }),
  };
}

export interface CustomerProject {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  /** The person's role on the project, as Projects itself decides it. */
  readonly role: ProjectRole;
}

/** The projects for this customer that this person can see, by the Projects visibility rule. */
export async function customerProjects(ctx: DomainContext, customerId: string): Promise<CustomerProject[]> {
  const linked = await db.execute<{ id: string }>(sql`
    select p.id::text as id from pm.projects p
     where p.org_id = ${ctx.orgId}
       and (p.crm_customer_id = ${customerId}
         or exists (select 1 from pm.integration_links l
                     where l.org_id = p.org_id and l.project_id = p.id and l.task_id is null
                       and l.target_type = 'core_customer' and l.target_id = ${customerId}))
     limit 200`);
  const ids = linked.rows.map((row) => row.id);
  if (ids.length === 0) return [];
  return (await listProjects(ctx, { ids })).map(({ id, key, name, status, role }) => ({
    id,
    key,
    name,
    status,
    role,
  }));
}

/**
 * The person's project roles on those projects, for the resolver: the role template of each project role,
 * limited to the projects where the person holds it.
 */
export function projectAssignments(
  projects: readonly Pick<CustomerProject, 'id' | 'role'>[],
): RoleAssignment[] {
  return PROJECT_ROLES.flatMap((role): RoleAssignment[] => {
    const mine = projects.filter((project) => project.role === role).map((project) => project.id);
    const template = getTemplate('projects.project_' + role);
    if (mine.length === 0 || !template || template.relation !== 'project') return [];
    return [
      { app: 'projects', role: template.id, permissions: template.permissions, scopes: { project: mine } },
    ];
  });
}

/** The projects section: only the rows the resolver allows for this person. */
export function projectsSection(
  projects: readonly CustomerProject[],
  allowsRow: (place: { project: string }) => boolean,
): SectionContent | null {
  const mine = projects.filter((project) => allowsRow({ project: project.id }));
  if (mine.length === 0) return null;
  return {
    facts: [{ label: 'Projects', value: String(mine.length) }],
    rows: mine.slice(0, 8).map((project) => ({
      id: project.id,
      title: project.name,
      detail: [project.key, label(project.status)].join(' · '),
      href: `/p/${encodeURIComponent(project.key)}`,
    })),
  };
}

/** One live customer of the session's organization, or null (another organization's, deleted, malformed id). */
export async function readCustomer(ctx: DomainContext, customerId: string): Promise<CustomerRow | null> {
  if (!UUID.test(customerId)) return null;
  const found = await db.execute<CustomerRow>(sql`
    select id::text as id, org_id::text as org_id, code, name, status, contact_name, contact_email
      from core.customers
     where id = ${customerId}::uuid and org_id = ${ctx.orgId}::uuid and deleted_at is null
     limit 1`);
  return found.rows[0] ?? null;
}

/** The client this customer is in the organization's own warehouse, when it has one. */
export async function warehouseClient(
  orgId: string,
  customer: Pick<CustomerRow, 'id' | 'code'>,
): Promise<{ readonly schema: string; readonly client: string } | null> {
  const schema = await wmsTenantSchemaFor(orgId);
  if (!schema) return null;
  const found = await db.execute<{ id: string }>(
    sql`select id::text as id from ${wmsTable(schema, 'clients')} where id::text = ${customer.id} or code = ${customer.code} order by (id::text = ${customer.id}) desc limit 1`,
  );
  const client = found.rows[0]?.id;
  return client ? { schema, client } : null;
}

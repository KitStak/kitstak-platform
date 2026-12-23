/**
 * The account panel in the CRM (UX-09, T-25): one account with a section from each app that knows them. The
 * account is found first by the CRM's own read, so a record on a board the person cannot open is not found.
 * `resolvePanel` then decides on the server which sections this person gets (plan, switch, role), and a loader
 * runs only for those. Money, profit and projects come from the reads behind the Money, Profit and Projects tabs
 * of the account, so the panel never shows more than they do. Read only: nothing here writes.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { canAccess, type Tenant } from '@kitstak/capabilities';
import {
  loadPanel,
  resolvePanel,
  type LoadedSection,
  type PanelSectionId,
  type SectionContent,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import { wmsTable } from '@kitstak/db/wms-tenants';
import { formatExactMoney } from '@/features/crm/lib/format';
import { routes } from '@/features/shell/routes';
import { formatCents } from '@/lib/ledger-balance';
import type { ServiceContext } from '../context';
import type { Account360Dto } from '../crm-contracts';
import { getAccount360 } from '../crm-records';
import { getItemLedger, ledgerBase } from '../ledger-bridge';
import { getItemProjects, type ItemProjectsDto } from '../projects-bridge';
import { getItemPulse } from '../pulse-bridge';
import { linkedCustomer, wmsBase } from '../wms-activity';
import {
  ledgerRoles,
  panelOrg,
  panelReadFailed,
  panelUser,
  projectsRoles,
  pulseRoles,
  warehouseClient,
  type Reader,
  type WarehouseClient,
} from './viewer';

export interface AccountPanel {
  readonly subject: {
    readonly kind: 'customer';
    readonly name: string;
    readonly code?: string;
    readonly status?: string;
  };
  readonly sections: readonly LoadedSection[];
  /** Where each action the person may take goes, as "section/action". The page there checks them again. */
  readonly actionLinks: Readonly<Record<string, string>>;
}

const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');
const day = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso.slice(0, 10) + 'T00:00:00Z'));
const joined = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

function relationship(account: Account360Dto, href: string): SectionContent {
  const { dealTotals: totals, currency } = account;
  return {
    href,
    facts: [
      { label: 'Account', value: account.name },
      ...(account.owners.length
        ? [{ label: 'Owner', value: account.owners.map((owner) => owner.name).join(', ') }]
        : []),
      { label: 'Contacts', value: String(account.contacts.length) },
      { label: 'Open deals', value: String(totals.openCount) },
      { label: 'Open value', value: formatExactMoney(totals.openValue, currency) },
      { label: 'Won', value: formatExactMoney(totals.wonValue, currency) },
    ],
    rows: account.deals.slice(0, 5).map((deal) => ({
      id: deal.id,
      title: deal.name,
      detail: joined(formatExactMoney(deal.value, currency), deal.stage?.name),
    })),
  };
}

async function financials(ctx: ServiceContext, itemId: string): Promise<SectionContent | null> {
  const ledger = await getItemLedger(ctx, itemId);
  if (ledger.reason === 'error') throw new Error('The Ledger balance could not be read.');
  if (!ledger.available || ledger.moneyHidden || !ledger.balance) return null;
  const { balance } = ledger;
  const money = (name: string, cents: string | null) =>
    cents === null ? [] : [{ label: name, value: formatCents(cents) }];
  return {
    ...(ledger.customerUrl ? { href: ledger.customerUrl } : {}),
    facts: [
      ...money('Balance', balance.balanceCents),
      ...money('Past due', balance.pastDueCents),
      { label: 'Open invoices', value: String(balance.openCount) },
    ],
    rows: ledger.invoices.slice(0, 5).map((invoice) => ({
      id: invoice.number,
      title: invoice.number,
      detail: joined(
        invoice.balanceCents === null ? null : formatCents(invoice.balanceCents),
        invoice.daysPastDue > 0
          ? invoice.daysPastDue === 1
            ? '1 day past due'
            : `${invoice.daysPastDue} days past due`
          : invoice.dueDate && `Due ${day(invoice.dueDate)}`,
      ),
      href: invoice.url,
    })),
  };
}

async function profit(ctx: ServiceContext, itemId: string): Promise<SectionContent | null> {
  const pulse = await getItemPulse(ctx, itemId);
  if (!pulse.available || pulse.moneyHidden || !pulse.client) return null;
  const { client } = pulse;
  const money = (name: string, cents: number | null) =>
    cents === null ? [] : [{ label: name, value: formatCents(cents) }];
  return {
    href: client.url,
    facts: [
      { label: 'Period', value: `${day(client.recent.from)} to ${day(client.recent.to)}` },
      ...money('Revenue', client.recent.revenueCents),
      ...money('Cost', client.recent.costCents),
      ...money('Profit', client.recent.profitCents),
      { label: 'Open jobs', value: String(client.openJobs) },
    ],
    rows: pulse.jobs.slice(0, 5).map((job) => ({
      id: job.id,
      title: job.name,
      detail: job.number,
      href: job.url,
    })),
  };
}

type LinkedProjects = ItemProjectsDto['work']['projects'];

function projects(shown: LinkedProjects, allowsRow: (place: { project: string }) => boolean) {
  const mine = shown.filter((project) => allowsRow({ project: project.id }));
  if (mine.length === 0) return null;
  return {
    facts: [{ label: 'Projects', value: String(mine.length) }],
    rows: mine.slice(0, 8).map((project) => ({
      id: project.id,
      title: project.name,
      detail: joined(project.key, label(project.status)),
      href: project.url,
    })),
  };
}

/** Terminal shipment order statuses, as in `../wms-link`. A deleted order keeps its status, so it is left out by date. */
const CLOSED_ORDERS = ['Shipped', 'Delivered', 'Cancelled'];
const listed = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

/**
 * Open orders and units on hand for the client. Each number needs its own warehouse permission and counts only
 * the warehouses where the person holds it.
 */
async function warehouse(
  ctx: ServiceContext,
  who: Reader,
  tenant: Tenant,
  wms: WarehouseClient,
): Promise<SectionContent | null> {
  const placed = panelUserIn(ctx, who, wms);
  const where = (permission: string) =>
    wms.warehouses.filter(
      (id) =>
        canAccess(
          tenant,
          placed,
          { permission },
          { orgId: ctx.orgId, scope: { client: wms.client, warehouse: id } },
        ).allow,
    );
  const count = async (name: string, places: readonly string[], query: ReturnType<typeof sql>) => {
    if (places.length === 0) return [];
    const found = await ctx.db.execute<{ n: unknown }>(
      sql`${query} and client_id::text = ${wms.client} and warehouse_id::text in (${listed(places)})`,
    );
    return [{ label: name, value: Number(found.rows[0]?.n ?? 0).toLocaleString('en-US') }];
  };
  const [orders, stock] = await Promise.all([
    count(
      'Open orders',
      where('wms.shipment_orders.view'),
      sql`select count(*) as n from ${wmsTable(wms.schema, 'shipment_orders')} where deleted_at is null and status not in (${listed(CLOSED_ORDERS)})`,
    ),
    count(
      'Units on hand',
      where('wms.total_inventory.view'),
      sql`select coalesce(sum(on_hand), 0) as n from ${wmsTable(wms.schema, 'inventory')} where true`,
    ),
  ]);
  const facts = [...orders, ...stock];
  return facts.length ? { href: warehouseUrl(wms), facts } : null;
}

const warehouseUrl = (wms: WarehouseClient) => `${wmsBase()}/clients/${encodeURIComponent(wms.client)}`;

/** The person with their warehouse roles bound to the warehouses each one covers. */
function panelUserIn(ctx: ServiceContext, who: Reader, wms: WarehouseClient) {
  const user = panelUser(ctx, who, { wms: wms.roles });
  return { ...user, principal: { ...user.principal, assignments: wms.placed } } as typeof user;
}

/** The panel for one account of the session's organization. */
export async function accountPanel(
  ctx: ServiceContext,
  orgSlug: string,
  itemId: string,
): Promise<AccountPanel> {
  const account = await getAccount360(ctx, itemId);
  const customer = await linkedCustomer(ctx, account.id);
  const status = customer ? label(customer.status) : undefined;
  const subject = {
    kind: 'customer' as const,
    name: account.name,
    ...(customer ? { code: customer.code, status } : {}),
  };
  // The panel is a signed in screen: an API token or a system job gets no section (`resolvePanel`).
  if (!ctx.userId || ctx.viaToken) return { subject, sections: [], actionLinks: {} };
  const who: Reader = { orgId: ctx.orgId, userId: ctx.userId };
  const tenant = await panelOrg(ctx);
  // A locked app contributes nothing, so its bridge is not asked at all.
  const open = (app: 'ledger' | 'pulse' | 'projects' | 'wms') =>
    (tenant.entitlements[app] ?? 'locked') !== 'locked';
  const linked = open('projects')
    ? await getItemProjects(ctx, account.id).catch((error: unknown) => {
        panelReadFailed('projects', error);
        return null;
      })
    : null;
  const shown = (linked?.work.projects ?? []).filter((project) => !project.archived);
  const [ledger, pulse, project, wms] = await Promise.all([
    open('ledger') ? ledgerRoles(ctx, who) : [],
    open('pulse') ? pulseRoles(ctx, who) : [],
    linked?.available
      ? projectsRoles(
          ctx,
          who,
          shown.map(({ id }) => id),
        )
      : [],
    customer && open('wms') ? warehouseClient(ctx, who, customer.id) : null,
  ]);

  const board = routes.item(orgSlug, account.board.id, account.id);
  const loaders: Partial<Record<PanelSectionId, SectionLoader>> = {
    // The shared customer record. An account with no link to one has none.
    ...(customer
      ? {
          'core.customer.overview': async () => ({
            facts: [
              { label: 'Name', value: customer.name },
              { label: 'Code', value: customer.code },
              { label: 'Status', value: label(customer.status) },
            ],
          }),
        }
      : {}),
    'crm.customer.relationship': async () =>
      relationship(account, `/${orgSlug}/crm/accounts/${encodeURIComponent(account.id)}`),
    ...(wms ? { 'wms.customer.warehouse': () => warehouse(ctx, who, tenant, wms) } : {}),
    'projects.customer.projects': async (section) => projects(shown, section.allowsRow),
    'ledger.customer.financials': () => financials(ctx, account.id),
    'pulse.customer.profit': () => profit(ctx, account.id),
  };
  const resolved = resolvePanel({
    tenant,
    user: panelUser(ctx, who, { ledger, pulse, projects: project, wms: wms?.roles }),
    host: 'crm',
    entity: 'customer',
    // The account was read under the session's organization.
    record: { orgId: ctx.orgId, scopes: wms ? { wms: { client: wms.client } } : {} },
  }).map((section) =>
    // The board decides who edits this account, whatever the role allows elsewhere.
    section.id === 'crm.customer.relationship' && !account.canEdit ? { ...section, actions: [] } : section,
  );
  const sections = await loadPanel(resolved, loaders, panelReadFailed);
  const links: Readonly<Record<string, string | null | undefined>> = {
    'crm.customer.relationship/edit': board,
    'wms.customer.warehouse/edit': wms && warehouseUrl(wms),
    'projects.customer.projects/create': linked?.createProjectUrl,
    'ledger.customer.financials/invoice':
      customer && `${ledgerBase()}/invoices/new?${new URLSearchParams({ customer: customer.id }).toString()}`,
  };
  return {
    subject,
    sections,
    actionLinks: Object.fromEntries(
      sections.flatMap((section) =>
        section.actions.flatMap((action) => {
          const key = `${section.id}/${action.id}`;
          const href = links[key];
          return href ? [[key, href] as const] : [];
        }),
      ),
    ),
  };
}

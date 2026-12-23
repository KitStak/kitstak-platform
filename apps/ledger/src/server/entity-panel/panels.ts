/**
 * The customer and vendor panels in Ledger (UX-09, T-25): one record with a section from each app that knows
 * it. The record is found first by Ledger's own scoped read, with the right its page needs, so a record of
 * another organization is not found. `resolvePanel` then decides on the server which sections this person
 * gets (plan, switch, seat, role), and a loader runs only for those. Read only: nothing here writes.
 *
 * The CRM and warehouse sections have no loader: Ledger has no bridge to either app for them, so they do
 * not show.
 */
import 'server-only';
import {
  loadPanel,
  resolvePanel,
  type EntityType,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import type { Tenant } from '@kitstak/capabilities';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { VENDOR_KIND_LABELS } from '@/lib/vendor-kinds';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { agingReport } from '@/server/domain/aging-reads';
import { getCustomer } from '@/server/domain/customers';
import { vendorMoney } from '@/server/domain/payables-reads';
import { getVendor } from '@/server/domain/vendors';
import { customerProfit, customerProjects, projectsSection, pulseRoles } from './sibling-reads';
import { coreAssignments, panelOrg, panelUser } from './viewer';

export interface EntityPanelData {
  readonly subject: {
    readonly kind: EntityType;
    readonly name: string;
    readonly code?: string;
    readonly status?: string;
  };
  readonly sections: readonly LoadedSection[];
}

type Loaders = Partial<Record<PanelSectionId, SectionLoader>>;

const positive = (cents: string) => BigInt(cents) > BigInt(0);

function load(
  ctx: DomainContext,
  access: LedgerAccess,
  entity: EntityType,
  tenant: Tenant,
  roles: { readonly core: readonly RoleAssignment[]; readonly bridged?: readonly RoleAssignment[] },
  loaders: Loaders,
): Promise<LoadedSection[]> {
  const sections = resolvePanel({
    tenant,
    user: panelUser(ctx, { ledger: access.assignments, ...roles }),
    host: 'ledger',
    entity,
    // The record was read under the session's organization. Ledger roles carry no place.
    record: { orgId: ctx.orgId },
  });
  return loadPanel(sections, loaders, (id) =>
    // A database error may carry names and amounts from query parameters.
    console.error('[ledger] entity panel section read failed', id),
  );
}

function dueLine(dueDate: string | null, daysPastDue: number | null): string | null {
  if (daysPastDue !== null && daysPastDue > 0)
    return daysPastDue === 1 ? '1 day past due' : `${daysPastDue} days past due`;
  return dueDate ? `Due ${formatIsoDate(dueDate)}` : null;
}

/**
 * The panel for one customer of the session's organization. Needs `money:read`, as the customer page does;
 * a customer of another organization, a deleted one or a malformed id is not found.
 */
export const customerPanel = scoped(async function customerPanel(
  ctx: DomainContext,
  access: LedgerAccess,
  id: string,
): Promise<EntityPanelData> {
  const customer = await getCustomer(ctx, id);
  const [tenant, core] = await Promise.all([panelOrg(ctx.orgId), coreAssignments(ctx)]);
  // A locked app contributes nothing, so its bridge is not asked at all.
  const open = (app: 'pulse' | 'projects') => (tenant.entitlements[app] ?? 'locked') !== 'locked';
  const [pulse, projects] = await Promise.all([
    open('pulse') ? pulseRoles(ctx) : [],
    open('projects') ? customerProjects(ctx, customer.id) : { projects: [], roles: [] },
  ]);
  const loaders: Loaders = {
    'core.customer.overview': async () => ({
      facts: [
        { label: 'Code', value: customer.code },
        { label: 'Status', value: customer.status },
        ...(customer.contactName ? [{ label: 'Contact', value: customer.contactName }] : []),
        ...(customer.contactEmail ? [{ label: 'Email', value: customer.contactEmail }] : []),
        ...(customer.phone ? [{ label: 'Phone', value: customer.phone }] : []),
      ],
    }),
    'ledger.customer.financials': async () => {
      // The read of the customer page, which checks `money:read` again.
      const row = (await agingReport(ctx, null, customer.id)).customers[0] ?? null;
      return {
        href: routes.customer(customer.id),
        facts: [
          { label: 'Owes you', value: formatCents(row?.totalCents ?? '0') },
          { label: 'Past due', value: formatCents(row?.pastDueCents ?? '0') },
          ...(row && positive(row.creditsCents)
            ? [{ label: 'Credits to apply', value: formatCents(row.creditsCents) }]
            : []),
          ...(row && positive(row.inDisputeCents)
            ? [{ label: 'In dispute', value: formatCents(row.inDisputeCents) }]
            : []),
          { label: 'Open invoices', value: String(row?.invoices.length ?? 0) },
        ],
        rows: (row?.invoices ?? []).slice(0, 5).map((invoice) => ({
          id: invoice.id,
          title: invoice.number ?? 'Invoice',
          detail: [formatCents(invoice.balanceCents), dueLine(invoice.dueDate, invoice.daysPastDue)]
            .filter(Boolean)
            .join(' · '),
          href: routes.invoice(invoice.number ?? invoice.id),
        })),
      };
    },
    'pulse.customer.profit': () => customerProfit(ctx, customer.id),
    'projects.customer.projects': async (section) => projectsSection(projects.projects, section.allowsRow),
  };
  return {
    subject: { kind: 'customer', name: customer.name, code: customer.code, status: customer.status },
    sections: await load(
      ctx,
      access,
      'customer',
      tenant,
      { core, bridged: [...pulse, ...projects.roles] },
      loaders,
    ),
  };
});

/**
 * The panel for one vendor of the session's organization. Needs `ap:read`, as the vendor page does; a vendor
 * of another organization, a deleted one or a malformed id is not found.
 */
export const vendorPanel = scoped(async function vendorPanel(
  ctx: DomainContext,
  access: LedgerAccess,
  id: string,
): Promise<EntityPanelData> {
  const vendor = await getVendor(ctx, id);
  const [tenant, core] = await Promise.all([panelOrg(ctx.orgId), coreAssignments(ctx)]);
  const status = vendor.archivedAt ? 'Archived' : 'Active';
  const loaders: Loaders = {
    'core.vendor.overview': async () => ({
      facts: [
        { label: 'Name', value: vendor.name },
        { label: 'Status', value: status },
        ...(vendor.kinds.length
          ? [{ label: 'Kind', value: vendor.kinds.map((kind) => VENDOR_KIND_LABELS[kind]).join(', ') }]
          : []),
        ...(vendor.email ? [{ label: 'Email', value: vendor.email }] : []),
        ...(vendor.phone ? [{ label: 'Phone', value: vendor.phone }] : []),
      ],
    }),
    'ledger.vendor.payables': async () => {
      // The read of the vendor page, which checks `ap:read` again.
      const money = await vendorMoney(ctx, vendor.id);
      if (!money) return null;
      return {
        href: routes.vendor(vendor.id),
        facts: [
          { label: 'You owe', value: formatCents(money.openCents) },
          { label: 'Past due', value: formatCents(money.pastDueCents) },
          ...(positive(money.creditsCents)
            ? [{ label: 'Credits to use', value: formatCents(money.creditsCents) }]
            : []),
          {
            label: 'Open bills',
            value: String(money.openBills.filter((bill) => bill.status !== 'credit').length),
          },
        ],
        rows: money.openBills.slice(0, 5).map((bill) => ({
          id: bill.id,
          title: bill.number ?? bill.vendorRef ?? 'Bill',
          detail: [
            formatCents(bill.balanceCents),
            bill.status === 'credit' ? 'Credit' : dueLine(bill.dueDate, bill.daysPastDue),
          ]
            .filter(Boolean)
            .join(' · '),
          href: `/bills/${encodeURIComponent(bill.number ?? bill.id)}`,
        })),
      };
    },
  };
  return {
    subject: { kind: 'vendor', name: vendor.name, status },
    sections: await load(ctx, access, 'vendor', tenant, { core }, loaders),
  };
});

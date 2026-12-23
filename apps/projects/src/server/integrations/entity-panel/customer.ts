/**
 * The customer panel in Projects (UX-09, T-25): one customer, with a section from each app that knows them.
 * `resolvePanel` decides on the server which sections this person gets (plan, switch, seat, role, scope); a
 * loader then reads only those.
 */
import 'server-only';
import { canAccess } from '@kitstak/capabilities';
import {
  loadPanel,
  resolvePanel,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import type { DomainContext } from '@/server/domain/_shared';
import { notFound } from '@/server/errors';
import {
  crmSection,
  customerProjects,
  label,
  projectAssignments,
  projectsSection,
  readCustomer,
  warehouseClient,
  wmsSection,
} from './customer-reads';
import { crmAssignments, crmReach, panelOrg, panelUser, wmsClientAssignments } from './viewer';

export interface CustomerPanel {
  readonly subject: {
    readonly kind: 'customer';
    readonly name: string;
    readonly code: string;
    readonly status: string;
  };
  readonly sections: readonly LoadedSection[];
}

/**
 * The panel for one customer of the session's organization. A customer of another organization, a deleted one
 * or a malformed id is not found. A section the person may not see is never read.
 */
export async function customerPanel(ctx: DomainContext, customerId: string): Promise<CustomerPanel> {
  const customer = await readCustomer(ctx, customerId);
  if (!customer) throw notFound('That client');
  const warehouse = await warehouseClient(ctx.orgId, customer);

  const [tenant, projects, crm, wms] = await Promise.all([
    panelOrg(ctx.orgId),
    customerProjects(ctx, customer.id),
    crmAssignments(ctx).catch((error: unknown) => {
      console.error('[projects] entity panel CRM roles read failed', error);
      return [];
    }),
    warehouse ? wmsClientAssignments(ctx, warehouse.schema, warehouse.client) : Promise.resolve(null),
  ]);
  const user = panelUser(ctx, [...projectAssignments(projects), ...crm, ...(wms?.roles ?? [])]);
  const sections = resolvePanel({
    tenant,
    user,
    host: 'projects',
    entity: 'customer',
    record: { orgId: customer.org_id, scopes: warehouse ? { wms: { client: warehouse.client } } : {} },
  });

  const reach = crmReach(crm);
  const loaders: Partial<Record<PanelSectionId, SectionLoader>> = {
    'core.customer.overview': async () => ({
      facts: [
        { label: 'Code', value: customer.code },
        { label: 'Status', value: label(customer.status) },
        ...(customer.contact_name ? [{ label: 'Contact', value: customer.contact_name }] : []),
        ...(customer.contact_email ? [{ label: 'Email', value: customer.contact_email }] : []),
      ],
    }),
    'crm.customer.relationship': () => crmSection(ctx, customer.id, reach),
    'wms.customer.warehouse': async () => {
      if (!warehouse || !wms) return null;
      // The section needs the client. Orders and receipts each need their own warehouse permission, and
      // only count in the warehouses where the person holds it.
      const placed = panelUser(ctx, wms.placed);
      const where = (permission: string) =>
        wms.warehouses.filter(
          (id) =>
            canAccess(
              tenant,
              placed,
              { permission },
              { orgId: customer.org_id, scope: { client: warehouse.client, warehouse: id } },
            ).allow,
        );
      return wmsSection(ctx, customer, {
        orders: where('wms.shipment_orders.view'),
        receipts: where('wms.purchase_orders.view'),
      });
    },
    'projects.customer.projects': async (section) => projectsSection(projects, section.allowsRow),
  };
  return {
    subject: { kind: 'customer', name: customer.name, code: customer.code, status: label(customer.status) },
    sections: await loadPanel(sections, loaders, (id, error) =>
      console.error('[projects] entity panel section read failed', id, error),
    ),
  };
}

/**
 * The universal entity panel's section contract (UX-09, T-25, brief section 11). Pure data, safe in client
 * bundles: which sections exist for each entity type, the app that contributes each one and the permission that
 * decides whether a person sees it. `resolvePanel` (./resolve) turns this into the sections one person gets.
 *
 * A section belongs to exactly one app. Its `permission` is a read of that app from the permission registry, and
 * each action names a permission of the same app. A host app never contributes another app's section: it loads the
 * section's data through that app's bridge (PACKAGE_BOUNDARIES.md).
 */
import type { Module } from '@kitstak/entitlements';
import type { CapabilityId } from '../registry';

export const ENTITY_TYPES = ['customer', 'product', 'employee', 'facility', 'vendor', 'project'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** The app that contributes a section. Core sections need no paid app. */
export type PanelApp = Module | 'core';
/** The app the panel is open in. */
export type PanelHost = Module | 'portal';

export interface PanelAction {
  readonly id: string;
  readonly label: string;
  /** A permission of the section's own app. A view only app offers no action. */
  readonly permission: string;
}

export interface PanelSection {
  readonly entity: EntityType;
  readonly app: PanelApp;
  readonly title: string;
  /** The read that shows the section. Without it the section is not there at all. */
  readonly permission: string;
  readonly actions?: readonly PanelAction[];
  /**
   * The built integration a host shows this section through, when one exists. The organization's switch for it
   * (`core.capability_settings`) then hides the section in that host. Read capabilities only.
   */
  readonly integrations?: Readonly<Partial<Record<PanelHost, CapabilityId>>>;
  /**
   * Scope kinds this section decides per row instead of for the record: a customer's projects are visible one by
   * one. The loader must ask `allowsRow` for every row it returns.
   */
  readonly rowScopes?: readonly string[];
}

export const PANEL_SECTIONS = {
  'core.customer.overview': {
    entity: 'customer',
    app: 'core',
    title: 'Overview',
    permission: 'core.org.read',
  },
  'crm.customer.relationship': {
    entity: 'customer',
    app: 'crm',
    title: 'Relationship',
    permission: 'crm.items.read',
    actions: [{ id: 'edit', label: 'Edit in CRM', permission: 'crm.items.write' }],
    integrations: { projects: 'projects.crm.deals' },
  },
  'wms.customer.warehouse': {
    entity: 'customer',
    app: 'wms',
    title: 'Warehouse',
    permission: 'wms.customers.view',
    actions: [{ id: 'edit', label: 'Edit in WMS', permission: 'wms.customers.edit' }],
    integrations: { crm: 'crm.wms.client_link', projects: 'projects.inventory.availability' },
  },
  'projects.customer.projects': {
    entity: 'customer',
    app: 'projects',
    title: 'Projects',
    permission: 'projects.projects.read',
    actions: [{ id: 'create', label: 'New project', permission: 'projects.projects.create' }],
    rowScopes: ['project'],
  },
  'ledger.customer.financials': {
    entity: 'customer',
    app: 'ledger',
    title: 'Financials',
    permission: 'ledger.money.read',
    actions: [{ id: 'invoice', label: 'New invoice', permission: 'ledger.invoices.write' }],
  },
  'pulse.customer.profit': {
    entity: 'customer',
    app: 'pulse',
    title: 'Profit',
    permission: 'pulse.money.read',
    integrations: {
      crm: 'crm.pulse.profit',
      projects: 'projects.pulse.profit',
      wms: 'wms.pulse.profit',
    },
  },

  'core.product.overview': {
    entity: 'product',
    app: 'core',
    title: 'Overview',
    permission: 'core.org.read',
  },
  'wms.product.inventory': {
    entity: 'product',
    app: 'wms',
    title: 'Inventory',
    permission: 'wms.products.view',
    actions: [{ id: 'edit', label: 'Edit in WMS', permission: 'wms.products.edit' }],
    integrations: { projects: 'projects.inventory.availability' },
  },

  'core.employee.overview': {
    entity: 'employee',
    app: 'core',
    title: 'Overview',
    permission: 'core.members.read',
  },
  'crew.employee.schedule': {
    entity: 'employee',
    app: 'crew',
    title: 'Schedule',
    permission: 'crew.schedule.read',
    actions: [{ id: 'manage', label: 'Manage in Crew', permission: 'crew.people.manage' }],
  },
  'crew.employee.attendance': {
    entity: 'employee',
    app: 'crew',
    title: 'Attendance',
    permission: 'crew.attendance.read',
  },
  'crew.employee.pay': {
    entity: 'employee',
    app: 'crew',
    title: 'Pay',
    permission: 'crew.pay.read',
  },
  'pulse.employee.labor': {
    entity: 'employee',
    app: 'pulse',
    title: 'Labor cost',
    permission: 'pulse.wages.read',
  },
  'projects.employee.work': {
    entity: 'employee',
    app: 'projects',
    title: 'Project work',
    permission: 'projects.members.read',
  },

  'core.facility.overview': {
    entity: 'facility',
    app: 'core',
    title: 'Overview',
    permission: 'core.org.read',
  },
  'wms.facility.warehouse': {
    entity: 'facility',
    app: 'wms',
    title: 'Warehouse',
    permission: 'wms.warehouse.view',
    actions: [{ id: 'edit', label: 'Edit in WMS', permission: 'wms.warehouse.edit' }],
    integrations: { crew: 'crew.sites.from_wms' },
  },
  'crew.facility.site': {
    entity: 'facility',
    app: 'crew',
    title: 'Crew site',
    permission: 'crew.schedule.read',
  },

  'core.vendor.overview': {
    entity: 'vendor',
    app: 'core',
    title: 'Overview',
    permission: 'core.org.read',
  },
  'wms.vendor.purchasing': {
    entity: 'vendor',
    app: 'wms',
    title: 'Purchasing',
    permission: 'wms.vendors.view',
    actions: [{ id: 'edit', label: 'Edit in WMS', permission: 'wms.vendors.edit' }],
  },
  'ledger.vendor.payables': {
    entity: 'vendor',
    app: 'ledger',
    title: 'Payables',
    permission: 'ledger.payables.read',
    actions: [{ id: 'bill', label: 'Enter a bill', permission: 'ledger.bills.enter' }],
  },

  'projects.project.overview': {
    entity: 'project',
    app: 'projects',
    title: 'Overview',
    permission: 'projects.projects.read',
    actions: [{ id: 'edit', label: 'Edit in Projects', permission: 'projects.projects.update' }],
  },
  'crm.project.deal': {
    entity: 'project',
    app: 'crm',
    // The linked CRM record is a deal or an account, so the tab does not say which.
    title: 'CRM',
    permission: 'crm.items.read',
    integrations: { projects: 'projects.crm.deals' },
  },
  'pulse.project.profit': {
    entity: 'project',
    app: 'pulse',
    title: 'Profit',
    permission: 'pulse.money.read',
    integrations: { projects: 'projects.pulse.profit', crm: 'crm.pulse.profit' },
  },
  'ledger.project.billing': {
    entity: 'project',
    app: 'ledger',
    title: 'Billing',
    permission: 'ledger.money.read',
  },
} as const satisfies Record<string, PanelSection>;

export type PanelSectionId = keyof typeof PANEL_SECTIONS;

/** A section's definition, read as the contract and not as its literal. */
export function panelSection(id: PanelSectionId): PanelSection {
  return PANEL_SECTIONS[id];
}

/** The sections of one entity type, in the order the panel shows them. */
export function sectionsFor(entity: EntityType): readonly PanelSectionId[] {
  return (Object.keys(PANEL_SECTIONS) as PanelSectionId[]).filter(
    (id) => PANEL_SECTIONS[id].entity === entity,
  );
}

export function isEntityType(value: unknown): value is EntityType {
  return typeof value === 'string' && (ENTITY_TYPES as readonly string[]).includes(value);
}

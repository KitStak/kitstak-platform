/** T-16 inventory. Keep this module free of server dependencies for navigation clients. */
import type { Module } from '@kitstak/entitlements';
export type AppId = Module | 'portal';
export interface Capability {
  readonly requires: readonly (Module | readonly [Module, ...Module[]])[];
  readonly description: string;
  readonly mode: 'read' | 'write';
  readonly writes?: Module;
  readonly fallback?: string;
  readonly permission?: string;
  readonly optIn?: boolean;
  readonly closesFallback?: boolean;
  readonly inReview?: boolean;
  readonly planned?: boolean;
}
export const CAPABILITIES = {
  'core.identity': {
    requires: [],
    description: 'Sign in, sessions, one cookie across apps',
    mode: 'read',
  },
  'core.org': {
    requires: [],
    description: 'Organizations, members, roles',
    mode: 'read',
  },
  'core.billing': {
    requires: [],
    description: 'Plan, entitlements, the access rule',
    mode: 'read',
  },
  'core.customers': {
    requires: [],
    description: 'Customer master, one write service',
    mode: 'read',
  },
  'core.vendors': {
    requires: [],
    description: 'Vendor master, one write service',
    mode: 'read',
  },
  'core.products': {
    requires: [],
    description: 'Product master',
    mode: 'read',
  },
  'core.facilities': {
    requires: [],
    description: 'Facility master',
    mode: 'read',
  },
  'core.people': {
    requires: [],
    description: 'Person master',
    mode: 'read',
  },
  'core.links': {
    requires: [],
    description: 'Typed links between records',
    mode: 'read',
  },
  'portal.launcher': {
    requires: [],
    description: 'Tiles for the apps the org has',
    mode: 'read',
  },
  'portal.search': {
    requires: [],
    description: 'Global search; each source requires its app',
    mode: 'read',
  },
  'portal.ask': {
    requires: [['pulse', 'ledger']],
    description: 'Questions over profit and overhead',
    mode: 'read',
  },
  'portal.setup_guide': {
    requires: [],
    description: 'Setup steps per app',
    mode: 'read',
  },
  'portal.billing': {
    requires: [],
    description: 'Plan, payment, cancel',
    mode: 'read',
  },
  'crm.app': {
    requires: ['crm'],
    description: 'Open crm',
    mode: 'read',
  },
  'wms.app': {
    requires: ['wms'],
    description: 'Open wms',
    mode: 'read',
  },
  'projects.automations': {
    requires: ['projects'],
    description: 'Manage and run task automation rules',
    mode: 'write',
    writes: 'projects',
  },
  'projects.custom_fields.manage': {
    requires: ['projects'],
    description: 'Manage project field definitions',
    mode: 'write',
    writes: 'projects',
  },
  'projects.app': {
    requires: ['projects'],
    description: 'Open projects',
    mode: 'read',
  },
  'pulse.app': {
    requires: ['pulse'],
    description: 'Open pulse',
    mode: 'read',
  },
  'crew.app': {
    requires: ['crew'],
    description: 'Open crew',
    mode: 'read',
  },
  'ledger.reports.vendor1099': {
    requires: ['ledger'],
    mode: 'read',
    description: 'Review vendor payments for 1099 reporting',
    permission: 'ledger.payables.read',
  },
  'ledger.app': {
    requires: ['ledger'],
    description: 'Open ledger',
    mode: 'read',
  },
  'crm.projects.tasks': {
    requires: ['crm', 'projects'],
    description: 'Projects tab on a CRM record: see and create linked tasks',
    mode: 'write',
    fallback: 'Tab hidden',
    writes: 'projects',
  },
  'crm.projects.programs': {
    requires: ['crm', 'projects'],
    description: 'Programs tab on a CRM account',
    mode: 'read',
    fallback: 'Tab hidden',
  },
  'crm.projects.deal_won': {
    requires: ['crm', 'projects'],
    description: 'A won deal triggers Projects automations',
    mode: 'write',
    fallback: 'Nothing happens',
    writes: 'projects',
    optIn: true,
  },
  'crm.pulse.profit': {
    requires: ['crm', 'pulse'],
    description: 'Pulse profit on a CRM record',
    mode: 'read',
    fallback: 'Tab hidden',
  },
  'crm.ledger.balances': {
    requires: ['crm', 'ledger'],
    description: 'Ledger balances and open invoices on an account',
    mode: 'read',
    fallback: 'Not shown',
  },
  'crm.wms.activity': {
    requires: ['crm', 'wms'],
    description: 'WMS orders on a CRM record timeline',
    mode: 'read',
    fallback: 'Not shown',
  },
  'crm.wms.order_request': {
    optIn: true,
    permission: 'wms.shipment_orders.create',
    requires: ['crm', 'wms'],
    description: 'Request a shipment order from a won deal',
    mode: 'write',
    writes: 'wms',
    fallback: 'Create orders inside WMS',
  },
  'crm.wms.client_link': {
    requires: ['crm', 'wms'],
    description: 'Link an account to a customer, with a WMS orders and stock peek',
    mode: 'read',
    fallback: 'Identity only card',
  },
  'crm.quotes.projects': {
    permission: 'projects.projects.create',
    requires: ['crm', 'projects'],
    description: 'Create a project from an approved CRM quote',
    mode: 'write',
    writes: 'projects',
    optIn: true,
    fallback: 'Export the approved quote from CRM',
  },
  'crm.quotes.priced': {
    permission: 'ledger.invoices.write',
    requires: ['crm', 'ledger'],
    description: 'A CRM quote priced by a Ledger estimate',
    mode: 'write',
    fallback: 'Quote with a total, export (FB-07)',
    writes: 'ledger',
  },
  'wms.crm.accounts': {
    requires: ['wms', 'crm'],
    description: 'Link a WMS client to a CRM account',
    mode: 'write',
    fallback: 'Not shown',
    writes: 'wms',
  },
  'wms.projects.tasks': {
    requires: ['wms', 'projects'],
    description: 'Projects tasks and health on WMS clients and orders',
    mode: 'write',
    fallback: 'Not shown',
    writes: 'projects',
  },
  'wms.pulse.profit': {
    requires: ['wms', 'pulse'],
    description: 'Pulse profit on WMS clients and work orders',
    mode: 'read',
    fallback: 'Not shown',
  },
  'wms.billing.to_ledger': {
    requires: ['wms', 'ledger'],
    description: 'Send a WMS bill to Ledger as a draft invoice',
    mode: 'write',
    fallback: 'Charge export (FB-04)',
    writes: 'ledger',
  },
  'wms.people.from_crew': {
    requires: ['wms', 'crew'],
    description: 'Crew people for task assignment',
    mode: 'read',
    fallback: 'WMS user list (FB-05)',
  },
  'wms.workorders.request': {
    permission: 'wms.work_orders.create',
    requires: ['wms', 'projects'],
    description: 'Accept a work order request from Projects',
    mode: 'write',
    fallback: 'Work orders made in WMS',
    writes: 'wms',
  },
  'projects.crm.deals': {
    requires: ['projects', 'crm'],
    description: 'CRM deals and accounts in Projects (customer 360, deal facts)',
    mode: 'read',
    fallback: 'Customer association only (B 6)',
  },
  'projects.inventory.availability': {
    requires: ['projects', 'wms'],
    description: 'WMS kits, free stock and recent orders in Projects',
    mode: 'read',
    fallback: 'Manual material needs (FB-01)',
  },
  'projects.inventory.allocate': {
    requires: ['projects', 'wms'],
    description: 'Reserve WMS inventory for a project',
    mode: 'write',
    fallback: 'Manual material needs (FB-01)',
    writes: 'wms',
    planned: true,
  },
  'projects.workorders.request': {
    permission: 'wms.work_orders.create',
    requires: ['projects', 'wms'],
    description: 'Ask WMS for a work order from a build',
    mode: 'write',
    fallback: 'Link a work order by hand',
    writes: 'wms',
  },
  'projects.pulse.profit': {
    requires: ['projects', 'pulse'],
    description: 'Pulse profit on projects and programs',
    mode: 'read',
    fallback: 'Estimated costs',
  },
  'projects.crew.time_off': {
    requires: ['projects', 'crew'],
    description: 'Crew time off on the workload view',
    mode: 'read',
    fallback: 'No marks',
  },
  'projects.labor.track': {
    requires: ['projects', 'crew'],
    description: 'Crew approved time on project labor',
    mode: 'read',
    fallback: 'Manual hours (FB-02)',
    planned: true,
  },
  'projects.billing.generate': {
    requires: ['projects', 'ledger'],
    description: 'Bill a project from Ledger',
    mode: 'write',
    fallback: 'Estimated costs (B 6)',
    writes: 'ledger',
    planned: true,
  },
  'projects.profitability.full': {
    requires: ['projects', 'wms', 'crew', 'ledger'],
    description: 'Full project profitability',
    mode: 'read',
    fallback: 'Estimated costs',
    planned: true,
  },
  'pulse.crm.deals': {
    requires: ['pulse', 'crm'],
    description: 'Jobs from CRM deals',
    mode: 'read',
    fallback: 'Jobs entered by hand',
  },
  'pulse.wms.jobs': {
    requires: ['pulse', 'wms'],
    description: 'Jobs and billing from WMS work orders',
    mode: 'read',
    fallback: 'Jobs entered by hand',
  },
  'pulse.projects.time': {
    requires: ['pulse', 'projects'],
    description: 'Projects time on Pulse jobs',
    mode: 'read',
    fallback: 'Manual log',
  },
  'pulse.programs': {
    requires: ['pulse', 'projects'],
    description: 'Programs page and sync',
    mode: 'read',
    fallback: 'Entry hidden',
  },
  'pulse.labor.from_crew': {
    requires: ['pulse', 'crew'],
    description: 'Crew hours feed Pulse labor; manual punches close',
    mode: 'read',
    fallback: 'Manual and file punches (OR-09)',
    closesFallback: true,
  },
  'pulse.labor.from_crew.by_job': {
    inReview: true,
    requires: ['pulse', 'crew'],
    description: 'Approved Crew hours split onto jobs',
    mode: 'write',
    fallback: 'Supervisor accepts hours by hand',
    writes: 'pulse',
    optIn: true,
  },
  'pulse.ledger.feed': {
    requires: ['pulse', 'ledger'],
    description: 'Ledger revenue and cost in Pulse',
    mode: 'read',
    fallback: 'Pulse own figures',
  },
  'crew.sites.from_wms': {
    requires: ['crew', 'wms'],
    description: 'Crew sites linked to WMS warehouses',
    mode: 'read',
    fallback: 'Crew own sites',
  },
  'crew.jobs.from_pulse': {
    requires: ['crew', 'pulse'],
    description: 'Floor jobs, labor classes and rates from Pulse',
    mode: 'read',
    fallback: 'No job on the punch',
  },
  'crew.builds.from_projects': {
    requires: ['crew', 'projects'],
    description: 'Planned builds in the Crew plan',
    mode: 'read',
    fallback: 'Plan from schedule only',
  },
  'crew.crm.won_deals': {
    requires: ['crew', 'crm'],
    description: 'Won deals as demand in the Crew plan',
    mode: 'read',
    fallback: 'Not shown',
  },
  'crew.ledger.agency_check': {
    requires: ['crew', 'ledger'],
    description: 'Shows that Ledger checks agency bills against hours',
    mode: 'read',
    fallback: 'Not shown',
  },
  'ledger.crm.accounts': {
    requires: ['ledger', 'crm'],
    description: 'Add a customer from CRM; billing emails and terms',
    mode: 'write',
    fallback: 'Customers typed in Ledger',
    writes: 'ledger',
  },
  'ledger.wms.bills': {
    requires: ['ledger', 'wms'],
    description: 'WMS bills become Ledger draft invoices',
    mode: 'write',
    fallback: 'WMS exports charges (FB-04)',
    writes: 'ledger',
  },
  'ledger.wms.purchase_orders': {
    requires: ['ledger', 'wms'],
    description: 'Match vendor bills to WMS purchase orders',
    mode: 'read',
    fallback: 'Bills without PO match',
  },
  'ledger.pulse.billing': {
    requires: ['ledger', 'pulse'],
    description: 'Bill Pulse jobs that are ready',
    mode: 'write',
    fallback: 'Invoices typed in Ledger',
    writes: 'ledger',
  },
  'ledger.pulse.repeating_costs': {
    requires: ['ledger', 'pulse'],
    description: 'Compare recurring bill drafts with repeating costs in Pulse',
    mode: 'read',
    fallback: 'Review recurring bill drafts manually',
  },
  'ledger.pulse.close': {
    requires: ['ledger', 'pulse'],
    description: 'Ledger month close locks the Pulse month in one transaction',
    mode: 'write',
    fallback: 'Ledger closes alone',
    writes: 'pulse',
  },
  'ledger.projects.tasks': {
    requires: ['ledger', 'projects'],
    description: 'Collection and close tasks in Projects',
    mode: 'write',
    fallback: 'Tasks kept in Ledger',
    writes: 'projects',
  },
  'ledger.projects.programs': {
    requires: ['ledger', 'projects'],
    description: 'Invoice program output',
    mode: 'write',
    fallback: 'Invoices typed in Ledger',
    writes: 'ledger',
  },
  'ledger.crew.agency_hours': {
    requires: ['ledger', 'crew'],
    description: 'Check agency bills against Crew approved hours',
    mode: 'read',
    fallback: 'No comparison shown',
  },
  'ledger.crm.quote_to_invoice': {
    requires: ['ledger', 'crm'],
    description: 'Turn an approved CRM quote into a Ledger invoice (brief figure 3)',
    mode: 'write',
    fallback: 'Invoices typed in Ledger',
    writes: 'ledger',
    planned: true,
  },
  'ledger.crew.labor_cost': {
    requires: ['ledger', 'crew'],
    description: 'Crew approved hours and rates become labor cost in Ledger (brief figure 3)',
    mode: 'write',
    fallback: 'Labor cost entered by hand',
    writes: 'ledger',
    planned: true,
  },
} as const satisfies Record<`${AppId | 'core'}.${string}`, Capability>;
export type CapabilityId = keyof typeof CAPABILITIES;
/**
 * Activation, deactivation and history rules of one application (CAP-05). `rule` and `gate` name the
 * code that enforces them as `path#symbol`; `test/lifecycle.test.ts` checks both exist and that the
 * access engine behaves as written here.
 */
export interface Lifecycle {
  /** `entitlement`: on when the organization's plan includes the app. `always`: on for everyone. */
  readonly activation: 'entitlement' | 'always';
  readonly activates: string;
  /** `view_only`: an ended plan leaves the app readable. `never`: the app cannot be removed. */
  readonly deactivation: 'view_only' | 'never';
  readonly deactivates: string;
  /** What happens to the app's records when it is deactivated. */
  readonly history: string;
  readonly rule: string | null;
  readonly gate: string | null;
}
export const MANIFESTS = {
  crm: {
    name: 'KitStak CRM',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.customers', 'core.links', 'core.billing'],
    provides: [
      'crm.app',
      'crm.projects.tasks',
      'crm.projects.programs',
      'crm.projects.deal_won',
      'crm.pulse.profit',
      'crm.ledger.balances',
      'crm.wms.activity',
      'crm.wms.client_link',
      'crm.wms.order_request',
      'crm.quotes.projects',
      'crm.quotes.priced',
    ],
    enhancesWith: [
      'crm.projects.tasks',
      'crm.projects.programs',
      'crm.projects.deal_won',
      'crm.pulse.profit',
      'crm.ledger.balances',
      'crm.wms.activity',
      'crm.wms.client_link',
      'crm.wms.order_request',
      'crm.quotes.projects',
      'crm.quotes.priced',
    ],
    owns: 'CRM accounts, opportunities (deals), CRM project boards, interactions; contacts until Core contacts exist; approved commercial quotes (RC-06)',
    extends: 'Customers (the CRM account becomes an extension of a core customer); target: contacts',
    reads: 'WMS orders and inventory, invoices, projects, jobs',
    publishes:
      'Record status and deal won events, deal.won.v1 on confirmed order requests, quote.approved.v1 for Ledger pricing',
    consumes: 'Target: shipment.confirmed.v1, invoice.paid.v1 (B 7)',
    routes_nav:
      'Every page under /[orgSlug] (apps/crm/src/app/(app)); nav apps/crm/src/features/shell/nav-registry.ts',
    bridge:
      'None today (AF-17); target @kitstak/crm-bridge with accounts, deal facts and the link command (T-10)',
    standalone:
      'Full pipeline, accounts, contacts and boards. Customer onboarding through Core customer creation (FB-03). Without Ledger, a quote has a total and is exported (FB-07, T-15)',
    on_removal:
      'View only: records stay readable; links from other apps keep pointing at accounts (packages/entitlements/src/read.ts#moduleAccess)',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history:
        'Accounts, deals, boards and quotes are kept and stay readable; nothing is deleted when the plan ends',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/crm/src/server/plan-gate.ts#PLAN_READ_ONLY_CODE',
    },
  },
  wms: {
    name: 'KitStak WMS',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.customers', 'core.products', 'core.links', 'core.billing'],
    provides: [
      'wms.app',
      'wms.crm.accounts',
      'wms.projects.tasks',
      'wms.pulse.profit',
      'wms.billing.to_ledger',
      'wms.people.from_crew',
      'wms.workorders.request',
    ],
    enhancesWith: [
      'wms.crm.accounts',
      'wms.projects.tasks',
      'wms.pulse.profit',
      'wms.billing.to_ledger',
      'wms.people.from_crew',
      'wms.workorders.request',
    ],
    owns: 'Inventory, receipts, allocations, movements, shipment and purchase and return orders, kitting work orders and kit recipes (RC-01), billing charges (billing_reports), carrier connections; products and warehouses until Core owns them',
    extends:
      'Customers (wms.clients as extension, RC-03), products (operational columns), vendors, facilities, people (basic directory)',
    reads: 'CRM accounts, Projects tasks and health, Pulse profit, Crew people, Ledger billing state',
    publishes:
      'Today: order status into pm.integration_events (E-11); wms_work_order_changed (E-14); wms_bill_sent, wms_bill_changed (E-16). Target: inventory.received.v1, shipment.confirmed.v1, and the work order status events of RC-01',
    consumes: 'Target: work_order.released.v1 (Projects), production.completed.v1 (RC-01)',
    routes_nav:
      '/dashboard, /inventory, /orders, /receiving, /shipments, /work-orders, /clients, /products, /billing, /reports, /settings and others under apps/wms/src/app/(app); nav apps/wms/src/config/nav-config.ts:237, nav-access.ts',
    bridge:
      'None today (AF-38); target @kitstak/wms-bridge with reads and the work order command (RC-01, T-10)',
    standalone:
      'Complete warehouse. Billing without Ledger exports charges (FB-04). Basic people list without Crew (FB-05, FB-09). Manual or API order intake (FB-08)',
    on_removal:
      'View only (apps/wms/src/server/auth/entitlements.ts#planReadOnlyError); bills already sent stay in Ledger',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history:
        'Inventory, orders, receipts and billing charges are kept and stay readable; exports keep working',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/wms/src/server/auth/entitlements.ts#planReadOnlyError',
    },
  },
  projects: {
    name: 'KitStak Projects',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.customers', 'core.links', 'core.billing'],
    provides: [
      'projects.app',
      'projects.automations',
      'projects.custom_fields.manage',
      'projects.crm.deals',
      'projects.inventory.availability',
      'projects.inventory.allocate',
      'projects.workorders.request',
      'projects.pulse.profit',
      'projects.crew.time_off',
      'projects.labor.track',
      'projects.billing.generate',
      'projects.profitability.full',
    ],
    enhancesWith: [
      'projects.crm.deals',
      'projects.inventory.availability',
      'projects.inventory.allocate',
      'projects.workorders.request',
      'projects.pulse.profit',
      'projects.crew.time_off',
      'projects.labor.track',
      'projects.billing.generate',
      'projects.profitability.full',
    ],
    owns: 'Projects, programs, builds, tasks, task time entries; production planning (RC-01)',
    extends:
      'Nothing. Projects keeps a pointer to the core customer (pm.projects.crm_customer_id), which is a read (R in ENTITY_REGISTRY.md section 3), not an extension',
    reads:
      'Customers (pointer pm.projects.crm_customer_id), CRM deals, WMS kits, stock and orders, Pulse jobs and profit, Crew time off',
    publishes:
      'Today: pm_program_changed, pm_time_logged into pulse.bridge_events (E-24). Target: work_order.released.v1, production.completed.v1 with WMS (RC-01)',
    consumes:
      'Today: CRM and WMS changes from pm.integration_events (apps/projects/src/server/integrations/events.ts:2). Target: quote.approved.v1, time_entry.approved.v1, inventory.received.v1, invoice.paid.v1',
    routes_nav:
      '/projects, /programs, /my-work, /inbox, /dashboards, /automations, /forms, /goals, /templates, /settings; nav built by hand in apps/projects/src/features/shell/sidebar.tsx (T-14)',
    bridge: '@kitstak/pm-bridge',
    standalone:
      'Manual material requirements (FB-01), manual hours (FB-02), estimated costs, basic reporting (B 6)',
    on_removal:
      'View only (apps/projects/src/server/plan-gate.ts#assertPlanAllows); links from CRM and WMS keep their cached status',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history: 'Projects, tasks, programs and their activity are kept and stay readable',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/projects/src/server/plan-gate.ts#assertPlanAllows',
    },
  },
  pulse: {
    name: 'KitStak Pulse',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.customers', 'core.links', 'core.billing'],
    provides: [
      'pulse.app',
      'pulse.crm.deals',
      'pulse.wms.jobs',
      'pulse.projects.time',
      'pulse.programs',
      'pulse.labor.from_crew',
      'pulse.labor.from_crew.by_job',
      'pulse.ledger.feed',
    ],
    enhancesWith: [
      'pulse.crm.deals',
      'pulse.wms.jobs',
      'pulse.projects.time',
      'pulse.programs',
      'pulse.labor.from_crew',
      'pulse.labor.from_crew.by_job',
      'pulse.ledger.feed',
    ],
    owns: 'Jobs and job costing (RC-02), labor rates, quote scenarios, metrics, dashboards, alerts; sites until Core facilities exist',
    extends: 'Customers (pulse.clients becomes an extension, RC-03), products',
    reads:
      'CRM deals, WMS work orders and billing, Projects time and programs, Crew hours, Ledger revenue and cost',
    publishes: 'Target: metric updates are reads, not events (unverified need)',
    consumes:
      'Today: pulse.bridge_events kinds wms_work_order_changed, crm_deal_stage_changed, pm_time_logged, pm_program_changed, ledger_doc_changed (packages/pulse-bridge/src/types.ts:234-240). Target: all seven B 7 events',
    routes_nav:
      '/jobs, /programs, /log, /profit, /labor, /alerts, /reports, /settings and others; nav apps/pulse/src/lib/nav.ts:56',
    bridge: '@kitstak/pulse-bridge',
    standalone:
      'Manual and file punch entry without Crew (RC-02, OR-09); jobs entered by hand; basic domain reports for others (FB-06)',
    on_removal: 'View only (apps/pulse/src/server/plan-gate.ts#assertPlanAllows)',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history: 'Jobs, costs, revenue and closed months are kept and stay readable',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/pulse/src/server/plan-gate.ts#assertPlanAllows',
    },
  },
  crew: {
    name: 'KitStak Crew',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.people', 'core.vendors', 'core.billing'],
    provides: [
      'crew.app',
      'crew.sites.from_wms',
      'crew.jobs.from_pulse',
      'crew.builds.from_projects',
      'crew.crm.won_deals',
      'crew.ledger.agency_check',
    ],
    enhancesWith: [
      'crew.sites.from_wms',
      'crew.jobs.from_pulse',
      'crew.builds.from_projects',
      'crew.crm.won_deals',
      'crew.ledger.agency_check',
    ],
    owns: 'Timekeeping and worked time (single writer when on, RC-02), schedules, attendance, time off, wages, workforce records; sites until Core facilities exist',
    extends: 'People (workforce extension of the Core person, RC-03), vendors (agency kind)',
    reads: 'WMS warehouses and users, Pulse labor classes and jobs, Projects builds, CRM won deals',
    publishes: 'Today: none (others pull). Target: time_entry.approved.v1 (B 7, RC-02)',
    consumes: 'Target: work_order.released.v1 (B 7)',
    routes_nav:
      '/today, /schedule, /time, /people, /attendance, /plan, /time-off, /skills, /settings and others; nav apps/crew/src/lib/nav.ts:48',
    bridge: '@kitstak/crew-bridge',
    standalone: 'Complete workforce app with its own sites',
    on_removal:
      'View only (apps/crew/src/server/plan-gate.ts#assertPlanAllows); Pulse reopens manual punch entry (OR-09); historical labor costs stay (B 10 figure 6)',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history: 'Schedules, punches, approved weeks and payroll exports are kept and stay readable',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/crew/src/server/plan-gate.ts#assertPlanAllows',
    },
  },
  ledger: {
    name: 'KitStak Ledger',
    licensed: true,
    requires: ['core.identity', 'core.org', 'core.customers', 'core.vendors', 'core.billing'],
    provides: [
      'ledger.app',
      'ledger.reports.vendor1099',
      'ledger.crm.accounts',
      'ledger.wms.bills',
      'ledger.wms.purchase_orders',
      'ledger.pulse.billing',
      'ledger.pulse.repeating_costs',
      'ledger.pulse.close',
      'ledger.projects.tasks',
      'ledger.projects.programs',
      'ledger.crew.agency_hours',
      'ledger.crm.quote_to_invoice',
      'ledger.crew.labor_cost',
    ],
    enhancesWith: [
      'ledger.crm.accounts',
      'ledger.wms.bills',
      'ledger.wms.purchase_orders',
      'ledger.pulse.billing',
      'ledger.pulse.repeating_costs',
      'ledger.pulse.close',
      'ledger.projects.tasks',
      'ledger.projects.programs',
      'ledger.crew.agency_hours',
      'ledger.crm.quote_to_invoice',
      'ledger.crew.labor_cost',
    ],
    owns: 'Invoices, bills, payments, accounts, journal entries, payment terms, estimates (priced extension of the CRM quote, RC-06)',
    extends:
      'Customers (ledger.customer_profiles), vendors (ledger.vendor_profiles); keeps issued address snapshots (AF-32)',
    reads:
      'CRM accounts and contacts, WMS bills and purchase orders, Pulse jobs, Projects programs and tasks, Crew agency hours',
    publishes: 'Today: ledger_doc_changed (E-44). Target: invoice.paid.v1 (B 7)',
    consumes:
      'Today: ledger.bridge_events kinds wms_bill_sent, wms_bill_changed (and three kinds nobody emits, G-1). Target: quote.approved.v1, inventory.received.v1, shipment.confirmed.v1, time_entry.approved.v1, production.completed.v1',
    routes_nav:
      '/invoices, /collections, /bills, /expenses, /bank, /close, /customers, /vendors, /payments, /journal, /reports, /settings; nav apps/ledger/src/lib/nav.ts:48',
    bridge: '@kitstak/ledger-bridge',
    standalone: 'Complete accounting with its own customers and vendors written through Core',
    on_removal:
      'View only (apps/ledger/src/server/plan-gate.ts#assertPlanAllows); WMS falls back to charge export (FB-04)',
    lifecycle: {
      activation: 'entitlement',
      activates:
        'A core.entitlements row for the app that reads as full access (active, a running trial, a late payment inside the grace days, a canceled plan inside its paid time)',
      deactivation: 'view_only',
      deactivates:
        'The row reads as view only (trial ended, payment late past the grace days, plan ended): pages and exports open, every change is refused. With no row, or after a staff revoke, the app is locked and leaves navigation',
      history: 'Invoices, bills, payments, the journal and closed months are kept and stay readable',
      rule: 'packages/entitlements/src/read.ts#moduleAccess',
      gate: 'apps/ledger/src/server/plan-gate.ts#assertPlanAllows',
    },
  },
  portal: {
    name: 'KitStak Portal',
    licensed: false,
    requires: ['core.identity', 'core.org', 'core.billing'],
    provides: ['portal.launcher', 'portal.search', 'portal.ask', 'portal.setup_guide', 'portal.billing'],
    enhancesWith: ['portal.ask'],
    owns: 'Nothing in a domain (R-8). Writes orgs through Better Auth at sign up',
    reads: 'Every app, for search, the setup guide and Ask',
    publishes: 'None',
    consumes: 'None',
    routes_nav:
      '/, /billing, /settings, /welcome (apps/portal/src/app/(app)); launcher tiles from getOrgPlan (apps/portal/src/server/entitlements.ts:76-95)',
    standalone:
      'Portal only is one of the 64 configurations: launcher, billing, settings and the setup guide',
    on_removal: 'Not removable',
    lifecycle: {
      activation: 'always',
      activates: 'On for every organization from sign up; no entitlement row',
      deactivation: 'never',
      deactivates: 'Not removable',
      history: 'Owns no domain records; billing history stays in Core',
      rule: null,
      gate: null,
    },
  },
} as const satisfies Record<
  AppId,
  {
    requires: readonly Extract<CapabilityId, `core.${string}`>[];
    provides: readonly CapabilityId[];
    enhancesWith: readonly CapabilityId[];
    name: string;
    licensed: boolean;
    owns: string;
    reads: string;
    routes_nav: string;
    standalone: string;
    on_removal: string;
    lifecycle: Lifecycle;
    [key: string]: unknown;
  }
>;

/** Only live, single-provider integrations can use the existing per-provider bridge gates.
 * Any-of and multi-provider features must resolve the whole group through providers(). */
type Inventory = typeof CAPABILITIES;
export type SingleProvider = {
  [K in CapabilityId]: Inventory[K] extends { planned: true } | { inReview: true }
    ? never
    : Inventory[K]['requires'] extends readonly [Module, Module]
      ? K
      : never;
}[CapabilityId];
export function providerFor<K extends SingleProvider>(capability: K): Inventory[K]['requires'][1] {
  return CAPABILITIES[capability].requires[1];
}

/** Keep qualified names here. The WMS tenant SQL guard reserves quoted schema prefixes in app sources. */
export function integration<K extends SingleProvider, U extends 'read' | 'write' | 'closes_fallback'>(
  id: K,
  use: U,
) {
  return [providerFor(id), use, id] as const;
}
export const WMS_APP = 'wms.app' as const;
export const WMS_PROVIDERS = {
  people: 'wms.people.from_crew',
  accounts: 'wms.crm.accounts',
  billing: 'wms.billing.to_ledger',
  tasks: 'wms.projects.tasks',
  profit: 'wms.pulse.profit',
} as const;

/** Both ends of each handoff use the same target permission. */
export const ORDER_HANDOFFS = {
  deal: { app: 'crm', source: 'crm.wms.order_request', target: 'crm.wms.order_request' },
  build: { app: 'projects', source: 'projects.workorders.request', target: 'wms.workorders.request' },
} as const satisfies Record<'deal' | 'build', { app: Module; source: CapabilityId; target: CapabilityId }>;

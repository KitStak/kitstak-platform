/**
 * Route-based page tab groups (BUILD_PLAN F4.6). Every tab is a real route so deep links work.
 * Pure data (relative imports only). Rendered by `<PageHeader tabs="<group>">`.
 */
import { NAV_PERMISSIONS as P } from './nav-config';

export interface PageTab {
  readonly label: string;
  readonly href: string;
  /** Any-of permission keys; empty = visible to everyone who can see the page. */
  readonly permission: readonly string[];
  readonly badge?: 'BETA' | 'NEW';
  /** Only the exact path activates this tab (index tab that prefixes its siblings). */
  readonly exact?: boolean;
  /** Extra path prefixes that also activate this tab (sibling routes outside its href). */
  readonly match?: readonly string[];
}

export type PageTabGroupKey =
  | 'orders'
  | 'shipments'
  | 'shipment-plans'
  | 'jobs'
  | 'tasks'
  | 'receiving'
  | 'inventory'
  | 'counts'
  | 'products'
  | 'organization'
  | 'lp'
  | 'billing'
  | 'users'
  | 'algorithms'
  | 'integrations'
  | 'monitoring'
  | 'carrier-errors'
  | 'serial'
  | 'transactions'
  | 'account';

type TabInit = Omit<PageTab, 'permission'> & { readonly permission?: string | readonly string[] };

const tab = (init: TabInit): PageTab => ({
  ...init,
  permission:
    init.permission === undefined
      ? []
      : typeof init.permission === 'string'
        ? [init.permission]
        : init.permission,
});

const CARRIER_ERRORS = '/integrations/carrier-errors';

export const PAGE_TAB_GROUPS: Readonly<Record<PageTabGroupKey, readonly PageTab[]>> = {
  orders: [
    tab({ label: 'Shipment orders', href: '/orders', permission: P.shipmentOrders, exact: true }),
    tab({ label: 'Shipped and canceled orders', href: '/orders/shipped', permission: P.shipmentOrders }),
    tab({ label: 'Return orders', href: '/orders/returns', permission: P.returnOrders }),
  ],
  shipments: [
    tab({
      label: 'Carrier shipment details',
      href: '/shipments',
      permission: P.carrierShipments,
      exact: true,
    }),
    tab({ label: 'End of the day', href: '/shipments/end-of-day', permission: P.endOfDay }),
  ],
  'shipment-plans': [
    tab({ label: 'Shipment plans', href: '/shipment-plans', permission: P.shipmentPlan, exact: true }),
    tab({ label: 'Shipment plan orders', href: '/shipment-plans/orders', permission: P.shipmentPlan }),
    tab({ label: 'Shipment plan LPs', href: '/shipment-plans/lps', permission: P.shipmentPlan }),
  ],
  jobs: [
    tab({ label: 'Wave rules', href: '/jobs/wave-rules', permission: P.waveRules }),
    tab({ label: 'Job management', href: '/jobs', permission: P.jobs, exact: true }),
    // Allocation exceptions, Wave log and Shortage are in the Reports menu: one entry each.
    tab({ label: 'Job types', href: '/settings/job-types', permission: P.jobTypes }),
  ],
  tasks: [
    tab({
      label: 'Order operations task details',
      href: '/tasks/order-operations',
      permission: P.taskDetails,
    }),
    tab({ label: 'Count task details', href: '/tasks/count', permission: P.taskDetails }),
    tab({ label: 'Replenishment task details', href: '/tasks/replenishment', permission: P.taskDetails }),
  ],
  receiving: [
    tab({ label: 'Purchase orders', href: '/receiving', permission: P.purchaseOrders, exact: true }),
    tab({ label: 'Vendors', href: '/receiving/vendors', permission: P.vendors }),
    tab({ label: 'Receiving history', href: '/receiving/history', permission: P.receivingHistory }),
    tab({ label: 'Putaway', href: '/receiving/putaway', permission: P.purchaseOrders }),
  ],
  inventory: [
    tab({ label: 'Total inventory', href: '/inventory', permission: P.totalInventory, exact: true }),
    tab({
      label: 'Inventory by location',
      href: '/inventory/by-location',
      permission: P.inventoryByLocation,
    }),
    tab({ label: 'Available to promise (ATP)', href: '/inventory/atp', permission: P.atp }),
    tab({ label: 'Kit inventory', href: '/inventory/kits', permission: P.kitInventory }),
    tab({
      label: 'Kit component inventory',
      href: '/inventory/kit-components',
      permission: P.kitComponents,
    }),
  ],
  counts: [
    tab({ label: 'Count plans', href: '/counts', permission: P.countPlans, exact: true }),
    tab({ label: 'Count location details', href: '/counts/locations', permission: P.countLocations }),
    tab({ label: 'Count SKU details', href: '/counts/skus', permission: P.countSkus }),
  ],
  products: [
    tab({ label: 'Products', href: '/products', permission: P.products, exact: true }),
    tab({ label: 'Product listings', href: '/products/listings', permission: P.productListings }),
  ],
  organization: [
    tab({ label: 'Clients', href: '/clients', permission: P.clients }),
    tab({ label: 'Customers', href: '/organization/customers', permission: P.customers }),
    tab({ label: 'Vendors', href: '/organization/vendors', permission: P.vendors }),
    tab({ label: 'Retailers', href: '/organization/retailers', permission: P.retailers }),
  ],
  lp: [
    tab({ label: 'LP types', href: '/settings/lp-types', permission: P.lpTypes }),
    tab({ label: 'LP numbers', href: '/settings/lp-numbers', permission: P.lpNumbers }),
  ],
  billing: [
    tab({ label: '3PL billing', href: '/billing', permission: P.billing, exact: true }),
    tab({ label: 'Billing report', href: '/billing/reports', permission: P.billingReport }),
    tab({ label: 'VAS operations', href: '/billing/vas', permission: P.vas }),
  ],
  users: [
    tab({ label: 'Users', href: '/settings/users', permission: P.users }),
    tab({ label: 'Roles', href: '/settings/roles', permission: P.roles }),
  ],
  algorithms: [
    tab({ label: 'Putaway algorithms', href: '/automation/algorithms/putaway', permission: P.algorithms }),
    tab({
      label: 'Allocation algorithms',
      href: '/automation/algorithms/allocation',
      permission: P.algorithms,
    }),
  ],
  integrations: [
    tab({ label: 'Channel integrations', href: '/integrations/channels', permission: P.integrationSetup }),
    tab({ label: 'Carrier integrations', href: '/integrations/carriers', permission: P.integrationSetup }),
    tab({
      label: 'Channel logs',
      href: '/integrations/logs/methods',
      permission: P.integrationLogs,
      match: ['/integrations/logs'],
    }),
  ],
  monitoring: [
    tab({
      label: 'Channel health overview',
      href: '/integrations/monitoring',
      permission: P.integrationMonitoring,
      exact: true,
    }),
    tab({
      label: 'Channel setup details',
      href: '/integrations/monitoring/setup',
      permission: P.integrationMonitoring,
    }),
    tab({
      label: 'Items for review',
      href: '/integrations/monitoring/missing-orders',
      permission: P.integrationMonitoring,
      match: [
        '/integrations/monitoring/recent-errors',
        '/integrations/monitoring/workflow-blocked',
        '/integrations/monitoring/listing-exceptions',
      ],
    }),
  ],
  'carrier-errors': [
    tab({
      label: 'Label generation',
      href: `${CARRIER_ERRORS}/label-generation`,
      permission: P.carrierMonitoring,
    }),
    tab({ label: 'Rate call', href: `${CARRIER_ERRORS}/rate-call`, permission: P.carrierMonitoring }),
    tab({
      label: 'Void/cancel label',
      href: `${CARRIER_ERRORS}/void-label`,
      permission: P.carrierMonitoring,
    }),
  ],
  serial: [
    tab({
      label: 'Serial number report',
      href: '/reports/serial-numbers',
      permission: P.serialNumbers,
      exact: true,
    }),
    tab({
      label: 'Serial number shipment history',
      href: '/reports/serial-numbers/shipment-history',
      permission: P.serialNumbers,
    }),
    tab({
      label: 'Serial number receiving history',
      href: '/reports/serial-numbers/receiving-history',
      permission: P.serialNumbers,
    }),
  ],
  transactions: [
    tab({
      label: 'Transaction history',
      href: '/reports/transaction-history',
      permission: P.transactionHistory,
      exact: true,
    }),
    tab({
      label: 'Serial number transaction history',
      href: '/reports/transaction-history/serial',
      permission: P.serialTransactions,
    }),
  ],
  account: [
    tab({ label: 'My profile', href: '/account/profile', permission: P.myProfile }),
    tab({ label: 'Change password', href: '/account/password', permission: P.changePassword }),
    tab({ label: 'My settings', href: '/account/preferences' }),
  ],
};

export const PAGE_TAB_GROUP_KEYS = Object.keys(PAGE_TAB_GROUPS) as readonly PageTabGroupKey[];

/** The tab group whose tabs contain `pathname` exactly (first match), if any. */
export function tabGroupForPath(pathname: string): PageTabGroupKey | null {
  return PAGE_TAB_GROUP_KEYS.find((key) => PAGE_TAB_GROUPS[key].some((t) => t.href === pathname)) ?? null;
}

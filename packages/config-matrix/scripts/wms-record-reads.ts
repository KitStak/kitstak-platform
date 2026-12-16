import type { Read } from './ci-paired';

const detail = (path: string, ...checks: string[]) => ({
  app: 'wms' as const,
  path,
  permission: checks.join(' | '),
});

// Group by which seeded profiles can reach the record lookup. A missing
// record then returns 404. Profiles without the relevant grant stop at 403.
// Calls that perform work during a read (e.g. GET jobs/:id) are excluded.
const provisioned = {
  'wms.missing-background-tasks': detail('/api/background-tasks/:id', 'session'),
  'wms.missing-counts': detail(
    '/api/counts/:id',
    'inventory.count_plans.view',
    'inventory.count_location_details.view',
    'inventory.count_sku_details.view',
  ),
  'wms.missing-counts-actors': detail(
    '/api/counts/:id/actors',
    'inventory.count_plans.view',
    'inventory.count_location_details.view',
    'inventory.count_sku_details.view',
  ),
  'wms.missing-custom-fields': detail('/api/custom-fields/:id', 'session'),
  'wms.missing-inventory-buckets': detail(
    '/api/inventory/buckets/:id',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-inventory-product-options': detail(
    '/api/inventory/product-options/:id',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-jobs-timeline': detail('/api/jobs/:id/timeline', 'fulfillment.job_management.view'),
  'wms.missing-kits': detail('/api/kits/:id', 'inventory.work_orders.view', 'reports.kit_inventory.view'),
  'wms.missing-locations': detail(
    '/api/locations/:id',
    'settings.locations.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-locations-log': detail(
    '/api/locations/:id/change-log',
    'settings.locations.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-locations-contents': detail(
    '/api/locations/:id/contents',
    'settings.locations.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-lp-numbers': detail(
    '/api/lp-numbers/:id',
    'settings.lp_numbers.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-lp-numbers-log': detail(
    '/api/lp-numbers/:id/change-log',
    'settings.lp_numbers.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-lp-types': detail(
    '/api/lp-types/:id',
    'settings.lp_types.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-lp-types-log': detail(
    '/api/lp-types/:id/change-log',
    'settings.lp_types.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-mobile-carts': detail(
    '/api/mobile-carts/:id',
    'settings.mobile_carts.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-mobile-carts-log': detail(
    '/api/mobile-carts/:id/change-log',
    'settings.mobile_carts.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-mobile-carts-job': detail(
    '/api/mobile-carts/:id/job',
    'settings.mobile_carts.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-orders': detail('/api/orders/:id', 'fulfillment.shipment_orders.view'),
  'wms.missing-products': detail(
    '/api/products/:id',
    'settings.products.view',
    'inventory.total_inventory.view',
  ),
  'wms.missing-purchase-orders': detail('/api/purchase-orders/:id', 'inventory.purchase_orders.view'),
  'wms.missing-purchase-orders-receipts': detail(
    '/api/purchase-orders/:id/receipts',
    'inventory.purchase_orders.view',
  ),
  'wms.missing-receipts': detail(
    '/api/receipts/:id',
    'inventory.receiving_history.view',
    'inventory.purchase_orders.view',
  ),
  'wms.missing-returns': detail('/api/returns/:id', 'inventory.return_orders.view'),
  'wms.missing-returns-history': detail('/api/returns/:id/history', 'inventory.return_orders.view'),
  'wms.missing-saved-views': detail('/api/saved-views/:id', 'session'),
  'wms.missing-shipment-packages': detail(
    '/api/shipment-packages/:id',
    'settings.shipment_packages.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-shipment-packages-log': detail(
    '/api/shipment-packages/:id/change-log',
    'settings.shipment_packages.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-shipment-plans': detail('/api/shipment-plans/:id', 'fulfillment.shipment_plan.view'),
  'wms.missing-shipments': detail('/api/shipments/:id', 'fulfillment.carrier_shipment_details.view'),
  'wms.missing-tags': detail('/api/tags/:id', 'session'),
  'wms.missing-vendors': detail(
    '/api/vendors/:id',
    'settings.vendors.view',
    'inventory.purchase_orders.view',
  ),
  'wms.missing-warehouses-log': detail(
    '/api/warehouses/:id/change-log',
    'settings.warehouse.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-warehouses-locations': detail(
    '/api/warehouses/:id/locations',
    'settings.warehouse.view',
    'settings.shipment_packages.view',
    'settings.lp_numbers.view',
    'settings.locations.view',
    'inventory.inventory_by_location.view',
  ),
  'wms.missing-waves': detail(
    '/api/waves/:id',
    'reports.wave_log_report.view',
    'automation.wave_rules.run',
    'automation.wave_rules.view',
  ),
  'wms.missing-work-orders': detail('/api/work-orders/:id', 'inventory.work_orders.view'),
};

const staff = {
  'wms.missing-algorithms': detail('/api/algorithms/:id', 'automation.algorithms.view'),
  'wms.missing-customers': detail('/api/customers/:id', 'settings.customers.view'),
  'wms.missing-customers-log': detail('/api/customers/:id/change-log', 'settings.customers.view'),
  'wms.missing-job-types': detail(
    '/api/job-types/:id',
    'settings.job_types.view',
    'automation.wave_rules.view',
  ),
  'wms.missing-rate-shopping-presets': detail(
    '/api/rate-shopping-presets/:id',
    'automation.rate_shopping.view',
  ),
  'wms.missing-retailers': detail('/api/retailers/:id', 'settings.retailers.view'),
  'wms.missing-retailers-log': detail('/api/retailers/:id/change-log', 'settings.retailers.view'),
  'wms.missing-wave-rules': detail('/api/wave-rules/:id', 'automation.wave_rules.view'),
  'wms.missing-workflows': detail('/api/workflows/:id', 'automation.workflows.view'),
  'wms.missing-workflows-runs': detail('/api/workflows/:id/runs', 'automation.workflows.view'),
};

const managersAndViewer = {
  'wms.missing-billing': detail('/api/billing/:id', 'settings.billing.view'),
  'wms.missing-billing-log': detail(
    '/api/billing/:id/change-log',
    'settings.billing.change_log',
    'settings.billing.view',
  ),
  'wms.missing-billing-reports': detail(
    '/api/billing-reports/:id',
    'settings.billing_report.view',
    'settings.billing.view',
  ),
  'wms.missing-billing-reports-log': detail(
    '/api/billing-reports/:id/change-log',
    'settings.billing_report.view',
    'settings.billing.view',
  ),
  'wms.missing-billing-reports-lines': detail(
    '/api/billing-reports/:id/lines',
    'settings.billing_report.view',
    'settings.billing.view',
  ),
  'wms.missing-vas-operations': detail('/api/vas-operations/:id', 'settings.vas_operations.view'),
  'wms.missing-vas-operations-log': detail(
    '/api/vas-operations/:id/change-log',
    'settings.vas_operations.view',
  ),
};

const managers = {
  'wms.missing-algorithms-log': detail('/api/algorithms/:id/change-log', 'automation.algorithms.change_log'),
  'wms.missing-clients': detail('/api/clients/:id', 'settings.clients.view'),
  'wms.missing-clients-log': detail(
    '/api/clients/:id/change-log',
    'settings.clients.change_log',
    'settings.clients.view',
  ),
  'wms.missing-job-types-log': detail('/api/job-types/:id/change-log', 'settings.job_types.change_log'),
  'wms.missing-rate-shopping-presets-log': detail(
    '/api/rate-shopping-presets/:id/change-log',
    'automation.rate_shopping.change_log',
  ),
  'wms.missing-roles': detail('/api/roles/:id', 'settings.roles.view', 'settings.users.view'),
  'wms.missing-roles-log': detail(
    '/api/roles/:id/change-log',
    'settings.roles.change_log',
    'settings.roles.view',
  ),
  'wms.missing-screen-configs': detail('/api/screen-configs/:id', 'settings.screen_configuration.view'),
  'wms.missing-screen-configs-log': detail(
    '/api/screen-configs/:id/change-log',
    'settings.screen_configuration.view',
  ),
  'wms.missing-wave-rules-log': detail('/api/wave-rules/:id/change-log', 'automation.wave_rules.change_log'),
  'wms.missing-workflows-log': detail('/api/workflows/:id/change-log', 'automation.workflows.change_log'),
};

export const wmsRecordReads = { ...provisioned, ...staff, ...managersAndViewer, ...managers } as const;

export function wmsRecordChecks(role: string): Read[] {
  if (!['admin', 'manager', 'operator', 'viewer', 'client', 'unprovisioned'].includes(role))
    throw Error('Unknown WMS fixture role');
  const manager = role === 'admin' || role === 'manager';
  return (Object.keys(wmsRecordReads) as (keyof typeof wmsRecordReads)[]).map((route): Read => {
    const allowed =
      role !== 'unprovisioned' &&
      (manager ||
        Object.hasOwn(provisioned, route) ||
        (role !== 'client' && Object.hasOwn(staff, route)) ||
        (role === 'viewer' && Object.hasOwn(managersAndViewer, route)));
    return [route, allowed ? 404 : 403, 'missingRecordId'];
  });
}

// The fixture verifies absence before either server runs. A successful
// response is always a regression, even if the response has no fields.
export const validWmsRecordRead: (route: string, data: unknown, role: string, id?: string) => boolean = () =>
  false;

export const mockWmsRecord: (route: string, role: string, id?: string) => unknown = () => {
  throw Error('No successful WMS missing-record responses');
};

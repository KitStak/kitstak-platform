import type { Read } from './ci-paired';

const grid = (path: string, ...permissions: string[]) => ({
  app: 'wms' as const,
  path,
  permission: permissions.join(' | '),
});
const byLocation = 'inventory.inventory_by_location.view';

// Only fixed list reads. Jobs, kits and wave rules can sweep, recalculate or schedule on GET.
export const extraWmsReads = {
  'wms.allocation-exceptions': grid('/api/allocation-exceptions', 'reports.wave_exceptions.view'),
  'wms.counts': grid('/api/counts', 'inventory.count_plans.view'),
  'wms.customers': grid('/api/customers', 'settings.customers.view'),
  'wms.end-of-day': grid('/api/end-of-day', 'fulfillment.end_of_day.view'),
  'wms.inventory-by-location': grid('/api/inventory/by-location', byLocation),
  'wms.job-types': grid('/api/job-types', 'settings.job_types.view', 'automation.wave_rules.view'),
  'wms.lp-numbers': grid('/api/lp-numbers', 'settings.lp_numbers.view', byLocation),
  'wms.lp-types': grid(
    '/api/lp-types',
    'settings.lp_types.view',
    'settings.lp_numbers.view',
    'settings.locations.view',
    byLocation,
  ),
  'wms.mobile-carts': grid('/api/mobile-carts', 'settings.mobile_carts.view', byLocation),
  'wms.putaway': grid('/api/putaway', 'inventory.purchase_orders.view'),
  'wms.rate-shopping-presets': grid('/api/rate-shopping-presets', 'automation.rate_shopping.view'),
  'wms.retailers': grid('/api/retailers', 'settings.retailers.view'),
  'wms.returns': grid('/api/returns', 'inventory.return_orders.view'),
  'wms.screen-configs': grid('/api/screen-configs', 'settings.screen_configuration.view'),
  'wms.shipment-packages': grid('/api/shipment-packages', 'settings.shipment_packages.view', byLocation),
  'wms.shipment-plans': grid('/api/shipment-plans', 'fulfillment.shipment_plan.view'),
  'wms.shortages': grid('/api/shortages', 'reports.shortage_report.view'),
  'wms.vas-operations': grid('/api/vas-operations', 'settings.vas_operations.view'),
  'wms.waves': grid('/api/waves', 'reports.wave_log_report.view'),
  'wms.work-orders': grid('/api/work-orders', 'inventory.work_orders.view'),
} as const;

type Grid = keyof typeof extraWmsReads;

// Fixed pre-cutover expectations. The client role has inventory and fulfillment
// lookups but no general settings or automation access.
const staffOnly = new Set<Grid>([
  'wms.customers',
  'wms.job-types',
  'wms.rate-shopping-presets',
  'wms.retailers',
  'wms.screen-configs',
  'wms.vas-operations',
]);
export function extraWmsChecks(role: string): Read[] {
  if (!['admin', 'manager', 'operator', 'viewer', 'client', 'unprovisioned'].includes(role))
    throw Error('Unexpected WMS role');
  return (Object.keys(extraWmsReads) as Grid[]).map((route): Read => {
    const forbidden =
      role === 'unprovisioned' ||
      (role === 'client' && staffOnly.has(route)) ||
      (route === 'wms.screen-configs' && role !== 'admin' && role !== 'manager') ||
      (route === 'wms.vas-operations' && role === 'operator');
    return [route, forbidden ? 403 : 200];
  });
}

// A scoped grid can be empty. Each returned row must still identify a record.
export function validExtraWmsRead(route: string, data: unknown): boolean {
  return (
    Object.hasOwn(extraWmsReads, route) &&
    Array.isArray(data) &&
    data.every(
      (item: unknown) =>
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        'id' in item &&
        typeof item.id === 'string' &&
        item.id.trim().length > 0,
    )
  );
}

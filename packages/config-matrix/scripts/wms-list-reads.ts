import type { Read } from './ci-paired';

// Keep the path allowlist separate from request data. The sole variable is
// the assigned MLT1 warehouse ID in a query parameter, never a path segment.
const list = (path: string, ...keys: string[]) => ({
  app: 'wms' as const,
  path: '/api/' + path,
  permission: keys.join(' | '),
});
const byLocation = 'inventory.inventory_by_location.view';
const total = 'inventory.total_inventory.view';
const orders = 'fulfillment.shipment_orders.view';
const packing = 'fulfillment.packing_station.view';
const station = 'inventory.return_station.view';
const countLines = ['inventory.count_location_details.view', 'inventory.count_sku_details.view'] as const;
const countViews = ['inventory.count_plans.view', ...countLines];
const countEditor = ['inventory.count_plans.create', 'inventory.count_plans.edit'];
const vas = ['settings.vas_operations.view', 'settings.billing.view'];
const warehouse = '?warehouseId=:id';

const checkCode = '?code=T08FIXTURE';
const scopedCode = warehouse + '&code=T08FIXTURE';
const workEdit = ['inventory.work_orders.create', 'inventory.work_orders.edit'];
const planEdit = ['fulfillment.shipment_plan.create', 'fulfillment.shipment_plan.edit'];
const availability = (path: string, key: string) =>
  list(
    path + '/availability' + (key === 'warehouse' ? checkCode : scopedCode),
    'settings.' + key + '.create',
    'settings.' + key + '.edit',
  );

export const wmsListReads = {
  'wms.list-picker-customers': list('pickers/customers', 'settings.customers.view'),
  'wms.list-picker-locations': list('pickers/locations', 'settings.locations.view', byLocation),
  'wms.list-picker-packages': list(
    'pickers/shipment-packages',
    'settings.shipment_packages.view',
    byLocation,
  ),
  'wms.list-picker-vendors': list(
    'pickers/vendors',
    'settings.vendors.view',
    'inventory.purchase_orders.view',
    'inventory.purchase_orders.create',
    'inventory.purchase_orders.edit',
  ),
  'wms.list-picker-lps': list('pickers/lps', 'settings.lp_numbers.view', byLocation),
  'wms.list-picker-services': list(
    'pickers/carrier-services',
    'integrations.carrier_monitoring.view',
    orders,
    'fulfillment.carrier_shipment_details.view',
  ),
  'wms.list-picker-jobs': list('pickers/jobs', 'fulfillment.job_management.view'),
  'wms.list-picker-orders': list('pickers/orders', orders),
  'wms.list-picker-users': list(
    'pickers/users',
    'settings.users.view',
    'automation.workflows.view',
    'reports.user_performance_report.view',
  ),
  'wms.list-picker-products': list('pickers/products', 'settings.products.view', total),
  'wms.list-algorithms': list('algorithms', 'automation.algorithms.view'),
  'wms.list-billing': list('billing', 'settings.billing.view'),
  'wms.list-billing-reports': list(
    'billing-reports',
    'settings.billing_report.view',
    'settings.billing.view',
  ),
  'wms.list-custom-fields': list('custom-fields', 'session'),
  'wms.list-listings': list('listings', 'settings.product_listing.view', total),
  'wms.list-tags': list('tags', 'session'),
  'wms.list-workflows': list('workflows', 'automation.workflows.view'),
  'wms.list-tasks': list('tasks', 'fulfillment.task_details.view'),
  'wms.list-methods': list('integration-logs/methods', 'integrations.integration_logs.view'),
  'wms.list-atp': list('inventory/atp', 'inventory.atp.view'),
  'wms.list-count-locations': list('counts/locations', countLines[0]),
  'wms.list-count-skus': list('counts/skus', countLines[1]),
  'wms.list-notifications': list('notifications', 'session'),
  'wms.list-printers': list('printers', 'session'),
  'wms.list-job-algorithms': list(
    'job-types/algorithms' + warehouse,
    'settings.job_types.create',
    'settings.job_types.edit',
    'settings.job_types.view',
  ),
  'wms.list-count-assignees': list(
    'counts/assignees' + warehouse,
    'inventory.count_plans.create_job',
    'inventory.count_location_details.create_recount',
    'inventory.count_sku_details.create_recount',
  ),
  'wms.list-count-job-types': list('counts/job-types' + warehouse, ...countViews),
  'wms.list-count-pick-locations': list('counts/pickers/locations' + warehouse, ...countEditor),
  'wms.list-count-pick-lps': list('counts/pickers/lps' + warehouse, ...countEditor),
  'wms.list-count-pick-products': list('counts/pickers/products' + warehouse, ...countEditor),
  'wms.list-job-assignees': list(
    'jobs/assignees' + warehouse + '&q=Ren',
    'fulfillment.job_management.assign',
    'fulfillment.task_details.update_task',
  ),
  'wms.list-po-lp-types': list('purchase-orders/lp-types' + warehouse, 'inventory.purchase_orders.view'),
  'wms.list-client-options': list('clients/options', 'session'),
  'wms.list-zones': list('locations/zones', 'settings.locations.view', byLocation),
  'wms.list-preset-options': list(
    'rate-shopping-presets/options',
    'automation.rate_shopping.view',
    'automation.workflows.view',
  ),
  'wms.list-vas-creators': list('vas-operations/creators', ...vas),
  'wms.list-vas-types': list('vas-operations/vas-types', ...vas),
  'wms.list-sequences': list('company/code-generation', 'settings.data_setup.view'),
  'wms.list-count-summary': list('counts/summary', ...countViews),
  'wms.list-inventory-reasons': list('inventory/reasons', byLocation, total),
  'wms.list-order-counts': list('orders/counts', orders),
  'wms.list-work-order-counts': list('work-orders/status-counts', 'inventory.work_orders.view'),
  'wms.list-return-open': list('returns/open' + warehouse, station),
  'wms.list-return-stations': list('returns/stations' + warehouse, station),
  'wms.list-return-code-mode': list(
    'returns/code-mode',
    'fulfillment.shipment_orders.create_rma',
    'inventory.return_station.receive_return',
  ),
  'wms.list-return-summary': list('returns/summary', 'inventory.return_orders.view'),
  'wms.list-return-kpis': list('returns/kpis' + warehouse, station),
  'wms.list-pack-history': list('packing/history' + warehouse, packing),
  'wms.list-pack-kpis': list('packing/kpis' + warehouse, packing),
  'wms.list-pack-orders': list('packing/orders' + warehouse, packing),
  'wms.list-pack-stations': list('packing/stations' + warehouse, packing),
  'wms.list-destinations': list('inventory/destinations' + warehouse + '&kind=location', byLocation),
  'wms.list-accuracy': list('counts/accuracy' + warehouse, ...countViews),
  'wms.list-count-code': list('counts/next-code', ...countEditor),
  'wms.list-work-code': list('work-orders/code-available' + checkCode, ...workEdit),
  'wms.list-work-next': list('work-orders/next-code', ...workEdit),
  'wms.list-po-code': list(
    'purchase-orders/code-check' + checkCode,
    'inventory.purchase_orders.create',
    'inventory.purchase_orders.edit',
  ),
  'wms.list-order-jobs': list(
    'orders/job-options' + warehouse,
    'fulfillment.shipment_orders.picking_job_operations',
  ),
  'wms.list-hospitals': list('packing/hospitals' + warehouse, packing),
  'wms.list-hospital-stock': list('packing/hospitals/stock' + warehouse, packing),
  'wms.list-hospital-targets': list('packing/hospitals/targets' + warehouse, packing),
  'wms.list-hospital-warehouses': list('packing/hospitals/warehouses', packing),
  'wms.list-report-runs': list('reports/inventory-snapshot/runs', 'reports.inventory_snapshot_report.view'),
  'wms.list-utilization': list('reports/location-utilization/summary', 'settings.locations.view'),
  'wms.list-schedules': list('reports/schedules', 'session'),
  'wms.list-overdue': list('end-of-day/overdue', 'fulfillment.end_of_day.view'),
  'wms.list-shipment-history': list('shipments/history', 'fulfillment.shipment_history.view'),
  'wms.list-shipment-facets': list(
    'shipments/facets',
    'fulfillment.carrier_shipment_details.view',
    'fulfillment.end_of_day.view',
    'fulfillment.shipment_history.view',
    'fulfillment.shipment_plan.view',
  ),
  'wms.list-label-candidates': list('shipments/label-candidates', 'fulfillment.shipment_orders.create_label'),
  'wms.list-plan-orders': list(
    'shipment-plans/orders',
    'fulfillment.shipment_plan.view_plan_orders',
    'fulfillment.shipment_plan.view',
  ),
  'wms.list-plan-lps': list(
    'shipment-plans/lps',
    'fulfillment.shipment_plan.view_plan_lps',
    'fulfillment.shipment_plan.view',
  ),
  'wms.list-eligible-orders': list('shipment-plans/eligible-orders' + warehouse, ...planEdit),
  'wms.list-plan-options': list('shipment-plans/options' + warehouse, ...planEdit),
  'wms.list-availability-warehouses': availability('warehouses', 'warehouse'),
  'wms.list-availability-locations': availability('locations', 'locations'),
  'wms.list-availability-lp-numbers': availability('lp-numbers', 'lp_numbers'),
  'wms.list-availability-lp-types': availability('lp-types', 'lp_types'),
  'wms.list-availability-mobile-carts': availability('mobile-carts', 'mobile_carts'),
  'wms.list-availability-shipment-packages': availability('shipment-packages', 'shipment_packages'),
} as const;

type Route = keyof typeof wmsListReads;
const names = Object.keys(wmsListReads) as Route[];
// Frozen seed behavior. The finance viewer may read billing and VAS, while
// the warehouse operator can assign tasks and process returns.
function allowed(route: Route, role: string) {
  if (role === 'admin' || role === 'manager') return true;
  if (role !== 'operator' && role !== 'viewer' && role !== 'client') return false;
  switch (route) {
    case 'wms.list-count-code':
    case 'wms.list-work-code':
    case 'wms.list-work-next':
    case 'wms.list-eligible-orders':
    case 'wms.list-plan-options':
    case 'wms.list-availability-warehouses':
    case 'wms.list-availability-locations':
    case 'wms.list-availability-lp-numbers':
    case 'wms.list-availability-lp-types':
    case 'wms.list-availability-mobile-carts':
    case 'wms.list-availability-shipment-packages':
    case 'wms.list-sequences':
    case 'wms.list-job-algorithms':
    case 'wms.list-count-assignees':
    case 'wms.list-count-pick-locations':
    case 'wms.list-count-pick-lps':
    case 'wms.list-count-pick-products':
      return false;
    case 'wms.list-po-code':
    case 'wms.list-order-jobs':
    case 'wms.list-label-candidates':
    case 'wms.list-job-assignees':
    case 'wms.list-return-code-mode':
      return role === 'operator';
    case 'wms.list-billing':
    case 'wms.list-billing-reports':
    case 'wms.list-vas-creators':
    case 'wms.list-vas-types':
      return role === 'viewer';
    case 'wms.list-utilization':
    case 'wms.list-algorithms':
    case 'wms.list-workflows':
    case 'wms.list-methods':
    case 'wms.list-preset-options':
    case 'wms.list-picker-customers':
      return role !== 'client';
    default:
      return true;
  }
}

export function wmsListChecks(role: string): Read[] {
  if (!['admin', 'manager', 'operator', 'viewer', 'client', 'unprovisioned'].includes(role))
    throw Error('Unknown WMS role');
  return names.map((route): Read => {
    const status = allowed(route, role) ? 200 : 403;
    return wmsListReads[route].path.includes(':id') ? [route, status, 'warehouseId'] : [route, status];
  });
}

type Row = Record<string, unknown>;
const object = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const rows = (data: unknown, valid: (x: Row) => boolean) =>
  Array.isArray(data) && data.every((x: unknown) => object(x) && valid(x));
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const tally = (value: unknown) => object(value) && Object.values(value).every(count);
const nullableText = (x: unknown) => x === null || text(x);
const options = (data: Row, keys: string[]) =>
  keys.every((k) => rows(data[k], (x) => text(x.value) && text(x.label)));
const named = (x: Row) => text(x.id) && text(x.name);

// Minimal required identity fields for each row DTO. Empty collections are
// legitimate for scoped roles. Check summaries separately from list rows.
const rowKeys = {
  'wms.list-algorithms': ['id', 'name'],
  'wms.list-billing': ['id', 'name'],
  'wms.list-billing-reports': ['id', 'contractId'],
  'wms.list-custom-fields': ['id', 'entityType'],
  'wms.list-listings': ['id', 'storeName'],
  'wms.list-tags': ['id', 'name'],
  'wms.list-workflows': ['id', 'name'],
  'wms.list-tasks': ['id', 'jobId'],
  'wms.list-methods': ['id', 'method'],
  'wms.list-atp': ['rowId', 'productId', 'warehouseId'],
  'wms.list-count-locations': ['id', 'planId'],
  'wms.list-count-skus': ['id', 'planId'],
  'wms.list-notifications': ['id', 'kind'],
  'wms.list-printers': ['warehouseId', 'warehouseCode'],
  'wms.list-job-algorithms': ['id', 'name'],
  'wms.list-count-assignees': ['id', 'name'],
  'wms.list-count-job-types': ['id', 'code'],
  'wms.list-count-pick-locations': ['id', 'code'],
  'wms.list-count-pick-lps': ['id', 'number'],
  'wms.list-count-pick-products': ['id', 'sku'],
  'wms.list-job-assignees': ['id', 'label'],
  'wms.list-po-lp-types': ['id', 'code'],
  'wms.list-client-options': ['id', 'name', 'code'],
  'wms.list-preset-options': ['id', 'label'],
  'wms.list-vas-creators': ['id', 'name'],
  'wms.list-vas-types': ['id', 'name'],
  'wms.list-sequences': ['key', 'label', 'nextCode'],
  'wms.list-return-stations': ['id', 'code'],
  'wms.list-pack-history': ['orderId', 'orderCode'],
  'wms.list-pack-orders': ['id', 'code'],
  'wms.list-plan-orders': ['id', 'planId', 'orderId'],
  'wms.list-plan-lps': ['id', 'planId', 'orderId', 'lpId'],
  'wms.list-eligible-orders': ['id', 'code', 'status'],
  'wms.list-label-candidates': ['id', 'code', 'warehouseCode', 'status'],
  'wms.list-shipment-history': ['id', 'productId'],
  'wms.list-schedules': ['id', 'gridKey', 'ownerId', 'cadence'],
  'wms.list-hospital-targets': ['id', 'code', 'areaType'],
} satisfies Partial<Record<Route, string[]>>;

export function validWmsListRead(route: string, data: unknown, role: string, id?: string): boolean {
  if (!Object.hasOwn(wmsListReads, route) || !allowed(route as Route, role)) return false;
  if (wmsListReads[route as Route].path.includes(':id') && !text(id)) return false;
  if (route.startsWith('wms.list-availability-'))
    return object(data) && object(data.taken) && Object.values(data.taken).every(text);
  if (route.startsWith('wms.list-picker-'))
    return rows(
      data,
      (x) =>
        text(x.id) && typeof x.label === 'string' && (x.sublabel === null || typeof x.sublabel === 'string'),
    );
  if (Object.hasOwn(rowKeys, route))
    return rows(data, (x) => rowKeys[route as keyof typeof rowKeys].every((k) => text(x[k])));
  switch (route) {
    case 'wms.list-destinations':
      return rows(
        data,
        (x) =>
          text(x.id) &&
          text(x.label) &&
          typeof x.description === 'string' &&
          nullableText(x.blocking) &&
          Array.isArray(x.notes) &&
          x.notes.every(text),
      );
    case 'wms.list-accuracy':
      return (
        object(data) &&
        data.days === 90 &&
        object(data.totals) &&
        count(data.totals.buckets) &&
        count(data.totals.lines) &&
        count(data.totals.plans) &&
        ['bySku', 'byLocation', 'byUser'].every((k) =>
          rows(data[k], (x) => text(x.key) && count(x.buckets) && count(x.exactBuckets)),
        ) &&
        rows(data.weekly, (x) => text(x.week) && count(x.buckets) && count(x.exactBuckets))
      );
    case 'wms.list-count-code':
      return object(data) && nullableText(data.code) && nullableText(data.defaultWarehouseId);
    case 'wms.list-work-next':
      return object(data) && nullableText(data.code);
    case 'wms.list-work-code':
      return object(data) && data.code === 'T08FIXTURE' && typeof data.available === 'boolean';
    case 'wms.list-po-code':
      return (
        object(data) &&
        data.code === 'T08FIXTURE' &&
        typeof data.taken === 'boolean' &&
        (data.taken ? text(data.message) : data.message === null)
      );
    case 'wms.list-order-jobs':
      return (
        object(data) &&
        nullableText(data.defaultJobTypeId) &&
        rows(data.jobTypes, (x) => text(x.id) && text(x.code)) &&
        rows(data.mergeableJobs, (x) => text(x.id) && text(x.code) && x.status === 'Pending')
      );
    case 'wms.list-hospitals':
      return rows(
        data,
        (x) => text(x.id) && text(x.code) && typeof x.detail === 'string' && typeof x.isDefault === 'boolean',
      );
    case 'wms.list-hospital-stock':
      return rows(
        data,
        (x) =>
          text(x.id) &&
          text(x.code) &&
          count(x.units) &&
          count(x.skus) &&
          rows(x.stock, (y) => text(y.inventoryId) && text(y.productId) && text(y.sku)),
      );
    case 'wms.list-hospital-warehouses':
      return rows(data, (x) => text(x.warehouseId) && count(x.hospitals) && count(x.units));
    case 'wms.list-report-runs':
      return rows(
        data,
        (x) =>
          text(x.warehouseId) &&
          text(x.warehouse) &&
          nullableText(x.latestDay) &&
          count(x.days) &&
          Array.isArray(x.missingDays) &&
          x.missingDays.every(text),
      );
    case 'wms.list-utilization':
      return (
        object(data) &&
        count(data.total) &&
        count(data.estimated) &&
        rows(data.bands, (x) => text(x.band) && count(x.count))
      );
    case 'wms.list-overdue':
      return (
        object(data) &&
        count(data.count) &&
        count(data.packages) &&
        nullableText(data.oldestShipDate) &&
        rows(data.rows, (x) => text(x.id) && text(x.warehouseCode))
      );
    case 'wms.list-shipment-facets':
      return (
        object(data) && options(data, ['warehouses', 'clients', 'carriers', 'carrierAccounts', 'services'])
      );
    case 'wms.list-plan-options':
      return (
        object(data) && nullableText(data.nextCode) && options(data, ['carriers', 'retailers', 'addresses'])
      );
    case 'wms.list-zones':
      return rows(data, (x) => text(x.zone) && count(x.binCount));
    case 'wms.list-pack-stations':
      return rows(data, (x) => text(x.id) && text(x.code) && x.warehouseId === id);
    case 'wms.list-work-order-counts':
    case 'wms.list-return-summary':
      return tally(data);
    case 'wms.list-count-summary':
      return object(data) && count(data.total) && count(data.locked) && tally(data.byStatus);
    case 'wms.list-inventory-reasons':
      return (
        object(data) &&
        rows(data.adjustmentReasons, named) &&
        rows(data.damageReasons, named) &&
        object(data.mandatoryReason) &&
        Object.values(data.mandatoryReason).every((v) => typeof v === 'boolean')
      );
    case 'wms.list-order-counts':
      return object(data) && count(data.backlog) && count(data.shipped);
    case 'wms.list-return-open':
      return object(data) && count(data.total) && rows(data.rows, (x) => text(x.id) && text(x.rmaCode));
    case 'wms.list-return-code-mode':
      return object(data) && typeof data.manual === 'boolean';
    case 'wms.list-return-kpis':
      return (
        object(data) &&
        count(data.returnedOrdersToday) &&
        count(data.returnedProductsToday) &&
        count(data.openReturns)
      );
    case 'wms.list-pack-kpis':
      return (
        object(data) &&
        count(data.ordersPackedToday) &&
        count(data.productsPackedToday) &&
        count(data.ordersToPack) &&
        count(data.packShortHeld) &&
        count(data.hospitalUnits) &&
        count(data.ordersWithWarnings) &&
        data.station === null
      );
    default:
      return false;
  }
}

export function mockWmsList(route: string, role: string, id?: string): unknown {
  if (!Object.hasOwn(wmsListReads, route) || !allowed(route as Route, role))
    throw Error('Unexpected WMS list success');
  if (route.startsWith('wms.list-availability-')) return { taken: {} };
  if (route.startsWith('wms.list-picker-')) return [{ id: 'row', label: 'Fixture', sublabel: null }];
  if (Object.hasOwn(rowKeys, route))
    return [Object.fromEntries(rowKeys[route as keyof typeof rowKeys].map((k) => [k, 'fixture']))];
  switch (route) {
    case 'wms.list-destinations':
      return [{ id: 'row', label: 'A', description: 'Storage', blocking: null, notes: [] }];
    case 'wms.list-accuracy':
      return {
        days: 90,
        totals: { buckets: 0, lines: 0, plans: 0 },
        bySku: [],
        byLocation: [],
        byUser: [],
        weekly: [],
      };
    case 'wms.list-count-code':
      return { code: null, defaultWarehouseId: null };
    case 'wms.list-work-next':
      return { code: 'WO1' };
    case 'wms.list-work-code':
      return { code: 'T08FIXTURE', available: true };
    case 'wms.list-po-code':
      return { code: 'T08FIXTURE', taken: false, message: null };
    case 'wms.list-order-jobs':
      return { defaultJobTypeId: null, jobTypes: [], mergeableJobs: [] };
    case 'wms.list-hospitals':
      return [{ id: 'row', code: 'HOSP', detail: 'Storage', isDefault: true }];
    case 'wms.list-hospital-stock':
      return [{ id: 'row', code: 'HOSP', units: 0, skus: 0, stock: [] }];
    case 'wms.list-hospital-warehouses':
      return [{ warehouseId: 'warehouse', hospitals: 1, units: 0 }];
    case 'wms.list-report-runs':
      return [{ warehouseId: 'warehouse', warehouse: 'A', latestDay: null, days: 0, missingDays: [] }];
    case 'wms.list-utilization':
      return { total: 1, estimated: 0, bands: [{ band: 'Empty', count: 1 }] };
    case 'wms.list-overdue':
      return { count: 0, packages: 0, oldestShipDate: null, rows: [] };
    case 'wms.list-shipment-facets':
      return { warehouses: [], clients: [], carriers: [], carrierAccounts: [], services: [] };
    case 'wms.list-plan-options':
      return { nextCode: null, carriers: [], retailers: [], addresses: [] };
    case 'wms.list-zones':
      return [{ zone: 'Fixture', binCount: 1 }];
    case 'wms.list-pack-stations':
      return [{ id: 'row', code: 'Fixture', warehouseId: id }];
    case 'wms.list-work-order-counts':
    case 'wms.list-return-summary':
      return { Pending: 1 };
    case 'wms.list-count-summary':
      return { total: 1, locked: 0, byStatus: { Pending: 1 } };
    case 'wms.list-inventory-reasons':
      return { adjustmentReasons: [], damageReasons: [], mandatoryReason: {} };
    case 'wms.list-order-counts':
      return { backlog: 1, shipped: 0 };
    case 'wms.list-return-open':
      return { total: 1, rows: [{ id: 'row', rmaCode: 'Fixture' }] };
    case 'wms.list-return-code-mode':
      return { manual: false };
    case 'wms.list-return-kpis':
      return { returnedOrdersToday: 1, returnedProductsToday: 2, openReturns: 0 };
    case 'wms.list-pack-kpis':
      return {
        ordersPackedToday: 1,
        productsPackedToday: 2,
        ordersToPack: 0,
        packShortHeld: 0,
        hospitalUnits: 0,
        ordersWithWarnings: 0,
        station: null,
      };
    default:
      throw Error('Unexpected WMS list path');
  }
}

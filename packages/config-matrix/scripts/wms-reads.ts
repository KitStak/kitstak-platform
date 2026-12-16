/**
 * WMS read-only HTTP characterization, T-08. The fixed paths and expected
 * outcomes come from the pre-cutover seeded roles. Keep the shipped orders
 * filter so this comparison never starts the backlog sweep.
 */
import type { Read, Scenario } from './ci-paired';

const read = (path: string, ...permissions: string[]) => ({
  app: 'wms' as const,
  path,
  permission: permissions.join(' | '),
});
const warehouse = ['settings.warehouse.view', 'inventory.inventory_by_location.view'];
export const wmsReads = {
  'wms.warehouses': read('/api/warehouses', ...warehouse),
  'wms.warehouse': read('/api/warehouses/:id', ...warehouse),
  'wms.roles': read('/api/roles', 'settings.roles.view', 'settings.users.view'),
  'wms.clients': read('/api/clients', 'session'),
  'wms.products': read('/api/products', 'settings.products.view', 'inventory.total_inventory.view'),
  'wms.locations': read('/api/locations', 'settings.locations.view', 'inventory.inventory_by_location.view'),
  'wms.inventory': read('/api/inventory', 'inventory.total_inventory.view'),
  'wms.orders': read('/api/orders?view=shipped', 'fulfillment.shipment_orders.view'),
  'wms.purchase-orders': read('/api/purchase-orders', 'inventory.purchase_orders.view'),
  'wms.vendors': read(
    '/api/vendors',
    'settings.vendors.view',
    'inventory.purchase_orders.view',
    'inventory.purchase_orders.create',
    'inventory.purchase_orders.edit',
  ),
  'wms.receipts': read('/api/receipts', 'inventory.receiving_history.view'),
  'wms.shipments': read('/api/shipments', 'fulfillment.carrier_shipment_details.view'),
  'wms.carriers': read(
    '/api/carriers',
    'integrations.integrations.create_setup',
    'integrations.integrations.edit_setup',
    'integrations.integrations.delete_setup',
    'integrations.carrier_monitoring.view',
  ),
  'wms.users': read('/api/users', 'settings.users.view'),
};

const shared: Read[] = [
  ['wms.warehouses', 200],
  ['wms.clients', 200],
  ['wms.products', 200],
  ['wms.locations', 200],
  ['wms.inventory', 200],
  ['wms.orders', 200],
  ['wms.purchase-orders', 200],
  ['wms.vendors', 200],
  ['wms.receipts', 200],
  ['wms.shipments', 200],
];

function seeded(role: 'admin' | 'manager' | 'operator' | 'viewer' | 'client'): Scenario {
  const alias = role === 'admin' ? 'owner' : role;
  const fixture = { email: 'warehouse-' + alias + '@example.test', slug: 'kitstak' };
  const managesUsers = role === 'admin' || role === 'manager';
  const access: Read[] = [
    ['wms.roles', managesUsers ? 200 : 403],
    ['wms.users', managesUsers ? 200 : 403],
    ['wms.carriers', role === 'client' ? 403 : 200],
  ];
  // The second warehouse is linked to the admin and manager. Everyone
  // else here has just MLT1. Probe both sides of that membership boundary.
  access.push(
    ['wms.warehouse', 200, 'warehouseId'],
    ['wms.warehouse', managesUsers ? 200 : 404, 'hiddenWarehouseId'],
  );
  return [fixture, role, ...shared, ...access];
}

export const wmsScenarios: Scenario[] = [
  seeded('admin'),
  seeded('manager'),
  seeded('operator'),
  seeded('viewer'),
  seeded('client'),
  [
    { email: 'maya@northwind-robotics.example', slug: 'northwind-robotics' },
    'unprovisioned',
    ...shared.map(([route]): Read => [route, 403]),
    ['wms.roles', 403],
    ['wms.users', 403],
    ['wms.carriers', 403],
    ['wms.warehouse', 403, 'warehouseId'],
    ['wms.warehouse', 403, 'hiddenWarehouseId'],
  ],
];

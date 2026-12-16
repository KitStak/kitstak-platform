import { expect, it } from 'vitest';
import { mockWmsList, validWmsListRead, wmsListChecks, wmsListReads } from '../scripts/wms-list-reads';
import { wmsReads } from '../scripts/wms-reads';
import { extraWmsReads } from '../scripts/wms-extra-reads';

it('pins the additional WMS GET paths and the only permitted query values', () => {
  const fixed = [
    'counts/next-code',
    'work-orders/next-code',
    'packing/hospitals/warehouses',
    'reports/inventory-snapshot/runs',
    'reports/location-utilization/summary',
    'reports/schedules',
    'end-of-day/overdue',
    'shipments/history',
    'shipments/facets',
    'shipments/label-candidates',
    'shipment-plans/orders',
    'shipment-plans/lps',
    'pickers/customers',
    'pickers/locations',
    'pickers/shipment-packages',
    'pickers/vendors',
    'pickers/lps',
    'pickers/carrier-services',
    'pickers/jobs',
    'pickers/orders',
    'pickers/users',
    'pickers/products',
    'algorithms',
    'billing',
    'billing-reports',
    'custom-fields',
    'listings',
    'tags',
    'workflows',
    'tasks',
    'integration-logs/methods',
    'inventory/atp',
    'counts/locations',
    'counts/skus',
    'notifications',
    'printers',
    'clients/options',
    'locations/zones',
    'rate-shopping-presets/options',
    'vas-operations/creators',
    'vas-operations/vas-types',
    'company/code-generation',
    'counts/summary',
    'inventory/reasons',
    'orders/counts',
    'work-orders/status-counts',
    'returns/code-mode',
    'returns/summary',
  ];
  const byWarehouse = [
    'counts/accuracy',
    'orders/job-options',
    'packing/hospitals',
    'packing/hospitals/stock',
    'packing/hospitals/targets',
    'shipment-plans/eligible-orders',
    'shipment-plans/options',
    'job-types/algorithms',
    'counts/assignees',
    'counts/job-types',
    'counts/pickers/locations',
    'counts/pickers/lps',
    'counts/pickers/products',
    'purchase-orders/lp-types',
    'returns/open',
    'returns/stations',
    'returns/kpis',
    'packing/history',
    'packing/kpis',
    'packing/orders',
    'packing/stations',
  ];
  const expected = [
    'shipment-packages/availability?warehouseId=:id&code=T08FIXTURE',
    'mobile-carts/availability?warehouseId=:id&code=T08FIXTURE',
    'lp-types/availability?warehouseId=:id&code=T08FIXTURE',
    'lp-numbers/availability?warehouseId=:id&code=T08FIXTURE',
    'locations/availability?warehouseId=:id&code=T08FIXTURE',
    'warehouses/availability?code=T08FIXTURE',
    'purchase-orders/code-check?code=T08FIXTURE',
    'work-orders/code-available?code=T08FIXTURE',
    'inventory/destinations?warehouseId=:id&kind=location',
    ...fixed,
    ...byWarehouse.map((path) => path + '?warehouseId=:id'),
    'jobs/assignees?warehouseId=:id&q=Ren',
  ];
  const entries = Object.values(wmsListReads);
  expect(entries.map((x) => x.path).sort()).toEqual(expected.map((x) => '/api/' + x).sort());
  const previous = new Set(Object.values({ ...wmsReads, ...extraWmsReads }).map((x) => x.path.split('?')[0]));
  for (const entry of entries) {
    expect(previous.has(entry.path.split('?')[0])).toBe(false);
    expect(entry.app).toBe('wms');
    expect(entry.permission).toBeTruthy();
    expect(entry).not.toHaveProperty('method');
  }
});

it('pins all 474 seeded outcomes, including the viewer billing exception and the unprovisioned user', () => {
  const managers = [
    'count-code',
    'work-code',
    'work-next',
    'eligible-orders',
    'plan-options',
    'availability-warehouses',
    'availability-locations',
    'availability-lp-numbers',
    'availability-lp-types',
    'availability-mobile-carts',
    'availability-shipment-packages',
    'sequences',
    'job-algorithms',
    'count-assignees',
    'count-pick-locations',
    'count-pick-products',
    'count-pick-lps',
  ];
  const finance = ['billing', 'billing-reports', 'vas-creators', 'vas-types'];
  const operations = ['po-code', 'order-jobs', 'label-candidates', 'job-assignees', 'return-code-mode'];
  const staff = ['utilization', 'picker-customers', 'algorithms', 'methods', 'workflows', 'preset-options'];
  const denied = {
    admin: [],
    manager: [],
    operator: [...managers, ...finance],
    viewer: [...managers, ...operations],
    client: [...managers, ...finance, ...operations, ...staff],
    unprovisioned: Object.keys(wmsListReads).map((x) => x.slice('wms.list-'.length)),
  };
  for (const [role, blocked] of Object.entries(denied)) {
    const checks = wmsListChecks(role);
    expect(checks).toHaveLength(79);
    expect(new Set(checks.map(([name]) => name))).toEqual(new Set(Object.keys(wmsListReads)));
    expect(
      checks
        .filter(([, status]) => status === 403)
        .map(([name]) => name)
        .sort(),
    ).toEqual(blocked.map((x) => 'wms.list-' + x).sort());
    for (const [name, status, key] of checks) {
      const { path } = wmsListReads[name as keyof typeof wmsListReads];
      expect(key).toBe(path.includes(':id') ? 'warehouseId' : undefined);
      const id = key ? 'assigned' : undefined;
      if (status === 403) {
        expect(validWmsListRead(name, mockWmsList(name, 'admin', id), role, id)).toBe(false);
        continue;
      }
      expect(status).toBe(200);
      const sample = mockWmsList(name, role, id);
      expect(validWmsListRead(name, sample, role, id), name).toBe(true);
      for (const invalid of [null, [{}], { error: 'failure' }])
        expect(validWmsListRead(name, invalid, role, id)).toBe(false);
      if (id) expect(validWmsListRead(name, sample, role)).toBe(false);
    }
  }
  expect(() => wmsListChecks('unknown')).toThrow();
});

it('rejects missing picker fields, incorrect warehouse, and malformed summary data', () => {
  const valid = (route: string, data: unknown) =>
    validWmsListRead('wms.list-' + route, data, 'manager', 'assigned');
  expect(valid('picker-users', [{ id: 'user', label: 'Name' }])).toBe(false);
  expect(valid('picker-users', [{ id: 'user', label: 'Name', sublabel: null }])).toBe(true);
  expect(valid('pack-stations', [{ id: 'station', code: 'P', warehouseId: 'other' }])).toBe(false);
  expect(valid('count-summary', { total: 0, locked: 0, byStatus: { Pending: -1 } })).toBe(false);
  expect(valid('order-counts', { shipped: 1, backlog: '0' })).toBe(false);
  expect(valid('return-open', { rows: [{ id: 'rma' }], total: 1 })).toBe(false);
  expect(valid('return-summary', {})).toBe(true);
  expect(valid('picker-unknown', [])).toBe(false);
});

it('checks scoped warehouse and shipment DTOs beyond a successful status', () => {
  const valid = (name: string, data: unknown) =>
    validWmsListRead('wms.list-' + name, data, 'admin', 'assigned');
  expect(valid('work-code', { code: 'other', available: true })).toBe(false);
  expect(valid('availability-locations', { taken: { code: false } })).toBe(false);
  expect(
    valid('hospital-stock', [{ id: 'h', code: 'HOSP', units: 1, skus: 1, stock: [{ inventoryId: 'item' }] }]),
  ).toBe(false);
  expect(
    valid('report-runs', [
      { warehouseId: 'a', warehouse: 'A', latestDay: null, days: 0, missingDays: [null] },
    ]),
  ).toBe(false);
  expect(valid('plan-lps', [{ id: 'id', planId: 'plan', orderId: 'order' }])).toBe(false);
  expect(valid('utilization', { total: 1, estimated: 1, bands: [{ band: 'Empty', count: -1 }] })).toBe(false);
});

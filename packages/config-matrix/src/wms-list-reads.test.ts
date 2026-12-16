import { expect, it } from 'vitest';
import { mockWmsList, validWmsListRead, wmsListChecks, wmsListReads } from '../scripts/wms-list-reads';
import { wmsReads } from '../scripts/wms-reads';
import { extraWmsReads } from '../scripts/wms-extra-reads';

it('pins the additional WMS GET paths and the only permitted query values', () => {
  const fixed = [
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

it('pins all 306 seeded outcomes, including the viewer billing exception and the unprovisioned user', () => {
  const managers = [
    'sequences',
    'job-algorithms',
    'count-assignees',
    'count-pick-locations',
    'count-pick-products',
    'count-pick-lps',
  ];
  const finance = ['billing', 'billing-reports', 'vas-creators', 'vas-types'];
  const operations = ['job-assignees', 'return-code-mode'];
  const staff = ['picker-customers', 'algorithms', 'methods', 'workflows', 'preset-options'];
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
    expect(checks).toHaveLength(51);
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

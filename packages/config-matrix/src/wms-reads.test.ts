import { expect, it } from 'vitest';
import { wmsReads, wmsScenarios } from '../scripts/wms-reads';
import { wmsMock } from './wms-mock';

it('pins the WMS GET allowlist, including the shipped filter and the only detail parameter', () => {
  expect(
    Object.values(wmsReads)
      .map((route) => route.path)
      .sort(),
  ).toEqual([
    '/api/carriers',
    '/api/clients',
    '/api/inventory',
    '/api/locations',
    '/api/orders?view=shipped',
    '/api/products',
    '/api/purchase-orders',
    '/api/receipts',
    '/api/roles',
    '/api/shipments',
    '/api/users',
    '/api/vendors',
    '/api/warehouses',
    '/api/warehouses/:id',
  ]);
  for (const route of Object.values(wmsReads)) {
    expect(route.app).toBe('wms');
    expect(route).not.toHaveProperty('method');
    expect(route.permission).toBeTruthy();
  }
});

it('compares all five seeded roles and preserves the missing profile and outside-warehouse controls', () => {
  const denied: Record<string, string[]> = {
    admin: [],
    manager: [],
    operator: ['wms.roles', 'wms.users'],
    viewer: ['wms.roles', 'wms.users'],
    client: ['wms.carriers', 'wms.roles', 'wms.users'],
  };
  expect(wmsScenarios.map(([, role]) => role)).toEqual([...Object.keys(denied), 'unprovisioned']);
  expect(new Set(wmsScenarios.map(([login]) => login.email)).size).toBe(6);
  for (const [fixture, role, ...checks] of wmsScenarios) {
    if (role === 'unprovisioned') {
      expect(fixture.slug).toBe('northwind-robotics');
      expect(checks).toEqual([['wms.warehouses', 403]]);
      continue;
    }
    expect(fixture.slug).toBe('kitstak');
    expect(fixture.email).toBe('warehouse-' + (role === 'admin' ? 'owner' : role) + '@example.test');
    expect(new Set(checks.map(([route]) => route))).toEqual(new Set(Object.keys(wmsReads)));
    const lists = checks.filter(([route]) => route !== 'wms.warehouse');
    expect(lists).toHaveLength(13);
    for (const [route, status, key] of lists) {
      expect(key).toBeUndefined();
      expect(status).toBe(denied[role]!.includes(route) ? 403 : 200);
    }
    expect(checks.filter(([route]) => route === 'wms.warehouse')).toEqual(
      role === 'admin' || role === 'manager'
        ? [['wms.warehouse', 200, 'hiddenWarehouseId']]
        : [
            ['wms.warehouse', 200, 'warehouseId'],
            ['wms.warehouse', 404, 'hiddenWarehouseId'],
          ],
    );
  }
});

it('refuses unsafe requests, missing scope and unexpected identities in the WMS test server', () => {
  const request = {
    url: new URL('http://127.0.0.1:3741/api/orders?view=shipped'),
    email: 'warehouse-viewer@example.test',
    org: 'kitstak',
    init: { method: 'GET', headers: { 'x-org-id': 'kitstak' } },
    records: { warehouseId: 'visible', hiddenWarehouseId: 'hidden' },
  };
  expect(wmsMock(request).status).toBe(200);
  expect(() => wmsMock({ ...request, init: { ...request.init, method: 'POST' } })).toThrow(
    'Invalid WMS read',
  );
  expect(() => wmsMock({ ...request, org: 'other' })).toThrow('Invalid WMS read');
  expect(() => wmsMock({ ...request, email: 'unknown@example.test' })).toThrow('Unexpected WMS identity');
  expect(() => wmsMock({ ...request, url: new URL('/api/orders', request.url) })).toThrow(
    'Unexpected WMS query',
  );
  expect(() => wmsMock({ ...request, records: {} })).toThrow('Missing WMS warehouse fixtures');
});

import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from '@kitstak/db/wms-permission-catalog';
import { expect, it } from 'vitest';
import { extraWmsChecks, extraWmsReads, validExtraWmsRead } from '../scripts/wms-extra-reads';
import type { MockRequest } from './ci-mock';
import { wmsExtraMock } from './wms-extra-mock';

const paths = [
  '/api/allocation-exceptions',
  '/api/counts',
  '/api/customers',
  '/api/end-of-day',
  '/api/inventory/by-location',
  '/api/job-types',
  '/api/lp-numbers',
  '/api/lp-types',
  '/api/mobile-carts',
  '/api/putaway',
  '/api/rate-shopping-presets',
  '/api/retailers',
  '/api/returns',
  '/api/screen-configs',
  '/api/shipment-packages',
  '/api/shipment-plans',
  '/api/shortages',
  '/api/vas-operations',
  '/api/waves',
  '/api/work-orders',
];
it('limits the extra WMS reads to the reviewed fixed grid paths', () => {
  expect(
    Object.values(extraWmsReads)
      .map((entry) => entry.path)
      .sort(),
  ).toEqual(paths);
  for (const entry of Object.values(extraWmsReads)) {
    expect(entry.app).toBe('wms');
    expect(entry).not.toHaveProperty('method');
    for (const permission of entry.permission.split(' | ')) {
      expect(permission).toMatch(/\.view$/);
      expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain(permission);
    }
  }
  expect(() => extraWmsChecks('unknown')).toThrow();
});

function request(email: string, path: string): MockRequest {
  return {
    url: new URL(path, 'http://127.0.0.1:3741'),
    email,
    org: 'demo',
    init: { method: 'GET', headers: { 'x-org-id': 'demo' } },
    records: {},
  };
}

// For these list permissions, the seeded client retains only the viewer's
// fulfillment, inventory and reports grants (apps/wms/src/server/db/seed/access.ts).
const client = DEFAULT_ROLE_PERMISSIONS.viewer.filter((key) =>
  PERMISSIONS.some((p) => p.key === key && ['fulfillment', 'inventory', 'reports'].includes(p.groupKey)),
);
const grants: Record<string, readonly string[]> = { ...DEFAULT_ROLE_PERMISSIONS, client, unprovisioned: [] };
it.each([
  ['admin', 20],
  ['manager', 20],
  ['operator', 18],
  ['viewer', 19],
  ['client', 14],
  ['unprovisioned', 0],
] as const)('checks every grid against seeded permissions for %s', async (role, allowed) => {
  const email =
    role === 'unprovisioned'
      ? 'maya@northwind-robotics.example'
      : 'warehouse-' + (role === 'admin' ? 'owner' : role) + '@example.test';
  const checks = extraWmsChecks(role);
  expect(checks).toHaveLength(paths.length);
  expect(new Set(checks.map(([key]) => key))).toEqual(new Set(Object.keys(extraWmsReads)));
  expect(checks.filter(([, status]) => status === 200)).toHaveLength(allowed);
  for (const [key, status, fixture] of checks) {
    expect(fixture).toBeUndefined();
    const { permission, path } = extraWmsReads[key as keyof typeof extraWmsReads];
    expect(status, key).toBe(permission.split(' | ').some((p) => grants[role]!.includes(p)) ? 200 : 403);
    const response = wmsExtraMock(request(email, path));
    expect(response.status, key).toBe(status);
    const body = await response.json();
    if (status === 200) expect(validExtraWmsRead(key, body.data)).toBe(true);
    else {
      expect(body.code).toBe('FORBIDDEN');
      expect(body.data).toBeUndefined();
    }
  }
});
it('accepts empty lists but checks each returned record and rejects unknown routes', () => {
  for (const key of Object.keys(extraWmsReads)) {
    expect(validExtraWmsRead(key, [])).toBe(true);
    for (const data of [null, {}, [null], [{}], [{ id: 'ok' }, { id: ' ' }], [{ id: 1 }]]) {
      expect(validExtraWmsRead(key, data)).toBe(false);
    }
  }
  expect(validExtraWmsRead('wms.jobs', [])).toBe(false);
});
it('rejects unrecognized requests in the grid mock', () => {
  const input = request('warehouse-owner@example.test', '/api/counts');
  expect(() => wmsExtraMock({ ...input, org: 'another' })).toThrow();
  expect(() => wmsExtraMock({ ...input, init: { ...input.init, method: 'POST' } })).toThrow();
  expect(() => wmsExtraMock({ ...input, email: 'unknown@example.test' })).toThrow();
  expect(() => wmsExtraMock(request(input.email, '/api/jobs'))).toThrow();
  expect(() => wmsExtraMock(request(input.email, '/api/counts?q=unexpected'))).toThrow();
});

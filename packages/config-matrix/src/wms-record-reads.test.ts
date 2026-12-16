import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from '@kitstak/db/wms-permission-catalog';
import { expect, it } from 'vitest';
import {
  mockWmsRecord,
  validWmsRecordRead,
  wmsRecordChecks,
  wmsRecordReads,
} from '../scripts/wms-record-reads';

// Keep the reviewed paths explicit. Some nearby GET handlers (including
// /api/jobs/:id) do maintenance work and are intentionally absent.
const paths = [
  'algorithms/:id',
  'algorithms/:id/change-log',
  'background-tasks/:id',
  'billing-reports/:id',
  'billing-reports/:id/change-log',
  'billing-reports/:id/ledger',
  'billing-reports/:id/lines',
  'billing/:id',
  'billing/:id/change-log',
  'billing/:id/charge-if-values?field=carrier',
  'clients/:id',
  'clients/:id/change-log',
  'clients/:id/crm',
  'clients/:id/pulse',
  'company/lookups/po_type/:id',
  'company/lookups/po_type/:id/change-log',
  'counts/:id',
  'counts/:id/actors',
  'counts/:id/ledger',
  'counts/:id/project-tasks',
  'counts/:id/sheet',
  'custom-fields/:id',
  'customers/:id',
  'customers/:id/change-log',
  'imports/batches/:id',
  'inventory/buckets/:id',
  'inventory/product-options/:id',
  'job-types/:id',
  'job-types/:id/change-log',
  'jobs/:id/timeline',
  'kits/:id',
  'locations/:id',
  'locations/:id/change-log',
  'locations/:id/contents',
  'locations/:id/ledger',
  'lookups/po_type/:id',
  'lp-numbers/:id',
  'lp-numbers/:id/change-log',
  'lp-types/:id',
  'lp-types/:id/change-log',
  'mobile-carts/:id',
  'mobile-carts/:id/change-log',
  'mobile-carts/:id/job',
  'orders/:id',
  'orders/:id/ledger',
  'orders/:id/project-tasks',
  'packing/orders/:id',
  'printouts/:id',
  'printouts/:id/change-log',
  'products/:id',
  'products/:id/programs',
  'purchase-orders/:id',
  'purchase-orders/:id/project-tasks',
  'purchase-orders/:id/receipts',
  'purchase-orders/:id/suggest',
  'rate-shopping-presets/:id',
  'rate-shopping-presets/:id/change-log',
  'receipts/:id',
  'retailers/:id',
  'retailers/:id/change-log',
  'returns/:id',
  'returns/:id/history',
  'roles/:id',
  'roles/:id/change-log',
  'saved-views/:id',
  'screen-configs/:id',
  'screen-configs/:id/change-log',
  'shipment-packages/:id',
  'shipment-packages/:id/change-log',
  'shipment-plans/:id',
  'shipments/:id',
  'tags/:id',
  'tasks/:id/pick-short-preview',
  'vas-operations/:id',
  'vas-operations/:id/change-log',
  'vendors/:id',
  'warehouses/:id/change-log',
  'warehouses/:id/locations',
  'wave-rules/:id',
  'wave-rules/:id/change-log',
  'waves/:id',
  'work-orders/:id',
  'work-orders/:id/project-tasks',
  'work-orders/:id/pulse',
  'workflows/:id',
  'workflows/:id/change-log',
  'workflows/:id/runs',
];
it('restricts WMS record probes to reviewed GETs with one fixture parameter', () => {
  expect(paths).toHaveLength(87);
  expect(
    Object.values(wmsRecordReads)
      .map((r) => r.path)
      .sort(),
  ).toEqual(paths.map((p) => '/api/' + p));
  for (const route of Object.values(wmsRecordReads)) {
    expect(route.app).toBe('wms');
    expect(route).not.toHaveProperty('method');
    expect(route.path.match(/:id/g)).toHaveLength(1);
    for (const key of route.permission.split(' | ')) {
      if (key !== 'session') expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain(key);
    }
  }
});

// WMS seed access.ts gives client profiles the viewer's fulfillment,
// inventory and reports rights for the routes in this set.
const client = DEFAULT_ROLE_PERMISSIONS.viewer.filter((key) =>
  PERMISSIONS.some((p) => p.key === key && ['fulfillment', 'inventory', 'reports'].includes(p.groupKey)),
);
const grants: Record<string, readonly string[]> = { ...DEFAULT_ROLE_PERMISSIONS, client, unprovisioned: [] };
it.each([
  ['admin', 87],
  ['manager', 87],
  ['operator', 61],
  ['viewer', 68],
  ['client', 49],
  ['unprovisioned', 0],
] as const)('checks permission before absence for %s', (role, count) => {
  const checks = wmsRecordChecks(role);
  expect(checks).toHaveLength(paths.length);
  expect(new Set(checks.map(([key]) => key))).toEqual(new Set(Object.keys(wmsRecordReads)));
  expect(checks.filter(([, status]) => status === 404)).toHaveLength(count);
  for (const [key, status, fixture] of checks) {
    const { permission } = wmsRecordReads[key as keyof typeof wmsRecordReads];
    const allowed =
      role !== 'unprovisioned' &&
      permission.split(' | ').some((p) => p === 'session' || grants[role]!.includes(p));
    expect(status, key).toBe(allowed ? 404 : 403);
    expect(fixture).toBe('missingRecordId');
    expect('l.' + key + '.' + role + '.missingrecordid').toMatch(/^[a-z][a-z0-9._-]{0,70}$/);
  }
});
it('rejects any successful response, including empty payloads and matching IDs', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  expect(() => wmsRecordChecks('anonymous')).toThrow();
  for (const key of Object.keys(wmsRecordReads)) {
    for (const value of [null, [], {}, { id }])
      expect(validWmsRecordRead(key, value, 'admin', id)).toBe(false);
    expect(() => mockWmsRecord(key, 'admin', id)).toThrow();
  }
});

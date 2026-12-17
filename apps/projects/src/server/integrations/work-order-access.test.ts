import { beforeEach, expect, it, vi } from 'vitest';
import { workOrderRequestsEnabled } from './work-order-access';
const mocks = vi.hoisted(() => ({ level: vi.fn(), schema: vi.fn(), table: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/entitlements', () => ({ orgSiblingLevel: mocks.level }));
vi.mock('./detect', () => ({ wmsTenantSchemaFor: mocks.schema, wmsTableExists: mocks.table }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.level.mockResolvedValue('full');
  mocks.schema.mockResolvedValue('warehouse');
  mocks.table.mockResolvedValue(true);
});
it('uses both handoff capabilities independently of the inventory card', async () => {
  expect(await workOrderRequestsEnabled('org')).toBe(true);
  expect(mocks.level).toHaveBeenCalledWith('org', 'projects', 'write', 'projects.workorders.request');
  expect(mocks.level).toHaveBeenCalledWith('org', 'wms', 'write', 'wms.workorders.request');
  expect(mocks.schema).toHaveBeenCalledWith('org');
  expect(mocks.table).toHaveBeenCalledWith('warehouse', 'work_orders');
});
it.each([
  ['off', 'full'],
  ['full', 'off'],
  ['full', 'read_only'],
  ['read_only', 'full'],
])('denies %s Projects and %s WMS before touching warehouse data', async (a, b) => {
  mocks.level.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  expect(await workOrderRequestsEnabled('org')).toBe(false);
  expect(mocks.schema).not.toHaveBeenCalled();
});
it('degrades to standalone if no warehouse exists or its tables are unavailable', async () => {
  mocks.schema.mockResolvedValueOnce(null);
  expect(await workOrderRequestsEnabled('org')).toBe(false);
  mocks.table.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'));
  expect(await workOrderRequestsEnabled('org')).toBe(false);
  expect(await workOrderRequestsEnabled('org')).toBe(false);
});

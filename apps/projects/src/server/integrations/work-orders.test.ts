import { expect, it, vi } from 'vitest';
import { workOrdersAvailable } from './work-orders';

const { level, schema } = vi.hoisted(() => ({ level: vi.fn(), schema: vi.fn() }));
vi.mock('@/server/entitlements', () => ({ orgSiblingLevel: level }));
vi.mock('./detect', () => ({ wmsTenantSchemaFor: schema }));

it('checks both write switches and resolves the active organization warehouse', async () => {
  level.mockResolvedValue('full');
  schema.mockResolvedValue('wms_qa');
  expect(await workOrdersAvailable('qa')).toBe(true);
  expect(level).toHaveBeenCalledWith('qa', 'projects', 'write', 'projects.workorders.request');
  expect(level).toHaveBeenCalledWith('qa', 'wms', 'write', 'wms.workorders.request');
  expect(schema).toHaveBeenCalledWith('qa');
  for (const state of ['read_only', 'off']) {
    level.mockResolvedValueOnce(state);
    expect(await workOrdersAvailable('qa')).toBe(false);
    level.mockResolvedValueOnce('full').mockResolvedValueOnce(state);
    expect(await workOrdersAvailable('qa')).toBe(false);
  }
  schema.mockResolvedValueOnce(null);
  expect(await workOrdersAvailable('qa')).toBe(false);
  level.mockRejectedValueOnce(new Error('unavailable'));
  expect(await workOrdersAvailable('qa')).toBe(false);
});

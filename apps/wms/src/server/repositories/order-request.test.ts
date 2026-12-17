import { describe, expect, it, vi, beforeEach } from 'vitest';
import { wmsAssignments } from '@kitstak/db/wms-access';
import { fromRequest } from './order-request';
import type { AuthContext } from '@/server/auth/context';
import type { AppDb } from '@/server/api/db';

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  plans: vi.fn(),
  fulfill: vi.fn(),
  level: vi.fn(),
  dev: vi.fn(),
}));
vi.mock('@/server/auth/credentials', () => ({ warehouseOrgId: async () => 'tenant' }));
vi.mock('@kitstak/db/sales-workflows', () => ({ salesEnabled: mocks.enabled }));
vi.mock('@kitstak/db/order-requests', () => ({ fulfillOrder: mocks.fulfill }));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  isDevAllowAll: mocks.dev,
  getModuleAccess: mocks.level,
  getEntitlementsFresh: mocks.plans,
}));
const assignments = wmsAssignments({ legacyRole: 'admin', hasProfile: true, roleCount: 0, granted: [] });
const active = { status: 'active' };
describe.each(['deal', 'build'] as const)('%s order authorization', (source) => {
  const app = source === 'deal' ? 'crm' : 'projects';
  const send = (roles = assignments, orgId = 'tenant', q = 'orderRequest=id') =>
    fromRequest(
      {} as AppDb,
      { user: { orgId, id: 'actor' }, assignments: roles } as AuthContext,
      source,
      new URLSearchParams(q),
      'customer',
      async () => ({ id: 'native' }),
    );
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dev.mockReturnValue(false);
    mocks.enabled.mockResolvedValue(true);
    mocks.plans.mockResolvedValue({ [app]: active, wms: active });
    mocks.fulfill.mockResolvedValue({ id: 'order' });
  });
  it('checks fresh plan and both switches before accepting a handoff', async () => {
    expect(await send()).toEqual({ id: 'order' });
    expect(mocks.plans).toHaveBeenCalledWith(
      {},
      'tenant',
      source === 'deal'
        ? { crm: 'crm.wms.order_request', wms: 'crm.wms.order_request' }
        : { projects: 'projects.workorders.request', wms: 'wms.workorders.request' },
    );
    if (source === 'deal') expect(mocks.enabled).toHaveBeenCalledWith({}, 'tenant', 'crm.wms.order_request');
    else expect(mocks.enabled).not.toHaveBeenCalled();
    expect(mocks.fulfill).toHaveBeenCalledTimes(1);
  });
  it('requires sales opt-in only for deals even under billing bypass', async () => {
    mocks.dev.mockReturnValue(true);
    mocks.level.mockResolvedValue('full');
    if (source === 'build') {
      expect(await send()).toEqual({ id: 'order' });
      expect(mocks.enabled).not.toHaveBeenCalled();
      return;
    }
    mocks.enabled.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('private'));
    await expect(send()).rejects.toThrow('unavailable');
    await expect(send()).rejects.toThrow('unavailable');
    expect(mocks.fulfill).not.toHaveBeenCalled();
  });
  it('refuses unavailable plan reads without exposing the underlying error', async () => {
    mocks.plans.mockRejectedValueOnce(new Error('private'));
    await expect(send()).rejects.toThrow('This order request is unavailable.');
    expect(mocks.fulfill).not.toHaveBeenCalled();
  });
  it('refuses either revoked plan, foreign workspace, missing rights and duplicate request parameters', async () => {
    for (const m of [app, 'wms']) {
      mocks.plans.mockResolvedValueOnce({ [app]: active, wms: active, [m]: null });
      await expect(send()).rejects.toThrow('unavailable');
    }
    await expect(send([])).rejects.toThrow('unavailable');
    await expect(send(assignments, 'other')).rejects.toThrow('unavailable');
    await expect(send(assignments, 'tenant', 'orderRequest=x&orderRequest=y')).rejects.toThrow('unavailable');
    expect(mocks.fulfill).not.toHaveBeenCalled();
  });
  it('honors disabled capabilities with billing bypassed and leaves standalone creation alone', async () => {
    mocks.dev.mockReturnValue(true);
    mocks.level.mockResolvedValueOnce('full').mockResolvedValueOnce('locked');
    await expect(send()).rejects.toThrow('unavailable');
    expect(await send(assignments, 'tenant', '')).toEqual({ id: 'native' });
    expect(mocks.fulfill).not.toHaveBeenCalled();
  });
});

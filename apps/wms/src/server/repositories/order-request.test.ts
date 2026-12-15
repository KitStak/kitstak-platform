import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { claimDealOrder, DealOrderConflict } from '@kitstak/events';
import { wmsAssignments } from '@kitstak/db/wms-access';
import { fromRequest } from './order-request';
import type { AuthContext } from '@/server/auth/context';
import type { AppDb } from '@/server/api/db';

const mocks = vi.hoisted(() => ({ plans: vi.fn(), fulfill: vi.fn(), level: vi.fn(), dev: vi.fn() }));
vi.mock('@/server/auth/credentials', () => ({ warehouseOrgId: async () => 'tenant' }));
vi.mock('@kitstak/db/order-requests', () => ({ fulfillOrder: mocks.fulfill }));
vi.mock('@kitstak/events', async (original) => ({
  ...(await original<typeof import('@kitstak/events')>()),
  claimDealOrder: vi.fn(),
}));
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
    mocks.plans.mockResolvedValue({ [app]: active, wms: active });
    mocks.fulfill.mockResolvedValue({ id: 'order' });
  });
  afterEach(() => vi.unstubAllEnvs());
  it('claims a deal only for a matching, opted-in Preview handoff', async () => {
    vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', 'tenant');
    vi.stubEnv('VERCEL_ENV', 'production');
    await send();
    expect(mocks.fulfill.mock.lastCall?.[6]).toBeUndefined();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', 'elsewhere');
    await send();
    expect(mocks.fulfill.mock.lastCall?.[6]).toBeUndefined();
    vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', 'tenant');
    await send();
    if (source === 'build') expect(mocks.fulfill.mock.lastCall?.[6]).toBeUndefined();
    else expect(mocks.fulfill.mock.lastCall?.[6]).toBeTypeOf('function');
  });
  if (source === 'deal')
    it('returns a conflict for stale wins, preserving unexpected failures for rollback', async () => {
      vi.stubEnv('KITSTAK_DEAL_WON_PREVIEW_ORG', 'tenant');
      vi.stubEnv('VERCEL_ENV', 'preview');
      const invoke = async (...args: unknown[]) => {
        const claim = args[6] as (deal: string, board: string) => Promise<string | null>;
        await claim('deal', 'board');
      };
      mocks.fulfill.mockImplementationOnce(invoke).mockImplementationOnce(invoke);
      vi.mocked(claimDealOrder)
        .mockRejectedValueOnce(new DealOrderConflict())
        .mockRejectedValueOnce(new Error('database fault'));
      await expect(send()).rejects.toMatchObject({ code: 'CONFLICT', status: 409 });
      expect(claimDealOrder).toHaveBeenCalledWith({}, 'tenant', 'deal', 'board', 'customer');
      await expect(send()).rejects.toThrow('database fault');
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
    expect(mocks.fulfill).toHaveBeenCalledTimes(1);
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

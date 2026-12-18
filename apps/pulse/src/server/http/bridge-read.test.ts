import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forbidden } from '@/server/errors';
import { GET as search } from '@/app/api/v1/integrations/search/route';
import { GET as preview } from '@/app/api/v1/materials/wms-preview/route';
import { GET as batch } from '@/app/api/v1/integrations/records/route';

const gates = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000007',
  auditDenied: vi.fn(),
  provider: vi.fn(),
  permission: vi.fn(),
  read: vi.fn(),
}));
vi.mock('@/server/session', () => ({
  getApiContext: async () => ({ org: { id: gates.orgId }, user: { id: 'reader' } }),
  auditDenied: gates.auditDenied,
}));
vi.mock('@/server/request-permission', () => ({ requirePermission: gates.permission }));
vi.mock('@/server/domain/_shared', () => ({ toDomainContext: () => ({ orgId: gates.orgId }) }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [] }));
vi.mock('@/server/entitlements', () => ({
  orgPulseAccess: async () => 'full',
  orgModuleAccess: gates.provider,
}));
vi.mock('@/server/domain/deleted', () => ({ assertAddressRefsReadable: vi.fn() }));
vi.mock('@/server/domain', () => ({ requirePulse: vi.fn(), previewWmsUsage: gates.read }));
vi.mock('@/server/integrations', () => ({ searchRecords: gates.read, resolveRecords: gates.read }));

const get = (route: typeof search, query: string) =>
  route(new Request('https://app.kitstak.test/api/v1/read?' + query), { params: Promise.resolve({}) });

beforeEach(() => {
  vi.clearAllMocks();
  gates.provider.mockResolvedValue('locked');
  gates.read.mockResolvedValue([]);
});

describe('X-4 explicit provider reads', () => {
  it.each([
    [search, 'type=crm_deal', 'crm'],
    [search, 'type=wms_work_order', 'wms'],
    [search, 'type=pm_project', 'projects'],
    [preview, 'job=job1', 'wms'],
  ] as const)('refuses explicit request %#', async (route, query, app) => {
    const response = await get(route, query);
    expect(response.status).toBe(402);
    expect(gates.auditDenied).not.toHaveBeenCalled();
    expect((await response.json()).error.code).toBe('NOT_ENTITLED');
    expect(gates.provider).toHaveBeenCalledWith(gates.orgId, app, app + '.app');
    expect(gates.permission).not.toHaveBeenCalled();
    expect(gates.read).not.toHaveBeenCalled();
  });
  it.each(['full', 'read_only'])('leaves %s availability to the operation', async (level) => {
    gates.provider.mockResolvedValue(level);
    const response = await get(search, 'type=crm_deal');
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([]);
  });
  it('preserves role refusals when the app is available', async () => {
    gates.provider.mockResolvedValue('full');
    gates.permission.mockRejectedValueOnce(forbidden());
    expect((await get(search, 'type=crm_deal')).status).toBe(403);
    expect(gates.auditDenied).toHaveBeenCalledTimes(1);
    expect(gates.auditDenied).toHaveBeenCalledWith({ org: { id: gates.orgId }, user: { id: 'reader' } });
    expect(gates.read).not.toHaveBeenCalled();
  });
  it('keeps the ambient batch available for offline link states', async () => {
    expect((await get(batch, 'targets=crm_deal:123,wms_work_order:456')).status).toBe(200);
    expect(gates.provider).not.toHaveBeenCalled();
  });
});

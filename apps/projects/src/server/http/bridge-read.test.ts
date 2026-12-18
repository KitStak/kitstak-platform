import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forbidden } from '@/server/errors';
import { GET as search } from '@/app/api/v1/integrations/search/route';
import { GET as record } from '@/app/api/v1/integrations/record/route';
import { GET as prefill } from '@/app/api/v1/programs/prefill/route';
import { GET as jobs } from '@/app/api/v1/programs/pulse-jobs/route';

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
  orgProjectsAccess: async () => 'full',
  orgSiblingLevel: gates.provider,
}));
vi.mock('@/server/domain/programs', () => ({ wizardPrefill: gates.read }));
vi.mock('@/server/domain', () => ({ requireProject: vi.fn() }));
vi.mock('@/server/integrations', () => ({ searchTargets: gates.read }));
vi.mock('@/server/integrations/record-detail', () => ({ getRecordDetail: gates.read }));
vi.mock('@/server/integrations/pulse-profit', () => ({ searchPulseJobs: gates.read }));

const get = (route: typeof search, query: string) =>
  route(new Request('https://app.kitstak.test/api/v1/read?' + query), { params: Promise.resolve({}) });

beforeEach(() => {
  vi.clearAllMocks();
  gates.provider.mockResolvedValue('off');
  gates.read.mockResolvedValue([]);
});

describe('X-4 explicit provider reads', () => {
  it.each([
    [search, 'type=crm_account', 'crm'],
    [search, 'type=wms_count', 'wms'],
    [record, 'type=crm_item&id=1', 'crm'],
    [record, 'type=wms_work_order&id=1', 'wms'],
    [prefill, 'crmItem=1', 'crm'],
    [jobs, 'purpose=related', 'pulse'],
  ] as const)('refuses explicit request %#', async (route, query, app) => {
    const response = await get(route, query);
    expect(response.status).toBe(402);
    expect(gates.auditDenied).not.toHaveBeenCalled();
    expect((await response.json()).error.code).toBe('NOT_ENTITLED');
    expect(gates.provider).toHaveBeenCalledWith(gates.orgId, app, 'read', app + '.app');
    expect(gates.permission).not.toHaveBeenCalled();
    expect(gates.read).not.toHaveBeenCalled();
  });
  it.each(['full', 'read_only'])('leaves %s availability to the operation', async (level) => {
    gates.provider.mockResolvedValue(level);
    const response = await get(search, 'type=crm_item');
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([]);
  });
  it('preserves role refusals when the app is available', async () => {
    gates.provider.mockResolvedValue('full');
    gates.permission.mockRejectedValueOnce(forbidden());
    expect((await get(search, 'type=crm_item')).status).toBe(403);
    expect(gates.auditDenied).toHaveBeenCalledTimes(1);
    expect(gates.auditDenied).toHaveBeenCalledWith({ org: { id: gates.orgId }, user: { id: 'reader' } });
    expect(gates.read).not.toHaveBeenCalled();
  });
  it('retains the 404 for a missing or invisible record on a licensed provider', async () => {
    gates.provider.mockResolvedValue('full');
    gates.read.mockResolvedValueOnce(null);
    expect((await get(record, 'type=wms_order&id=1')).status).toBe(404);
  });
  it('keeps local data, templates and copied programs independent', async () => {
    expect((await get(search, 'type=core_customer')).status).toBe(200);
    expect((await get(prefill, 'template=a&crmItem=1')).status).toBe(200);
    expect((await get(prefill, 'copy=b&crmItem=1')).status).toBe(200);
    expect(gates.provider).not.toHaveBeenCalled();
  });
});

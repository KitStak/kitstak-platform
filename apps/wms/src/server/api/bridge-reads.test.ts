import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({
  user: { id: 'tester', orgId: 'org-1', tenantSchema: 'wms' },
  access: vi.fn(),
  allowed: vi.fn(),
  projects: vi.fn(async () => ({ projects: [], people: [] })),
  accounts: vi.fn(async () => ({ available: false, accounts: [] })),
}));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: gate.access,
}));
vi.mock('@/server/api/db', () => ({ getPlatformDb: () => ({}), getTenantDbFor: () => ({}) }));
vi.mock('@/server/auth/session', () => ({
  getRequestSession: () => ({ ok: true, user: gate.user }),
  readCookie: () => null,
}));
vi.mock('@/server/auth/context', () => ({ buildAuthContext: () => ({ user: gate.user, restrictions: [] }) }));
vi.mock('@/server/auth/audit', () => ({ writeAudit: vi.fn() }));
vi.mock('@/server/auth/permissions', () => ({ allows: gate.allowed }));
vi.mock('@/server/repositories/work-orders-api', () => ({ WO_PERMISSIONS: { view: 'work-orders.view' } }));
vi.mock('@/server/crm/accounts', () => ({ searchCrmAccounts: gate.accounts }));
vi.mock('@/server/projects/bridge', () => ({ getProjectOptions: gate.projects }));

const { GET: projects } = await import('@/app/api/project-tasks/options/route');
const { GET: accounts } = await import('@/app/api/crm/accounts/route');

function read(path: string) {
  const get = path.startsWith('crm/') ? accounts : projects;
  return get(new NextRequest('http://localhost/api/' + path), { params: Promise.resolve({}) });
}

describe('ADR-017 explicit bridge reads', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    gate.allowed.mockReturnValue(true);
    gate.access.mockImplementation(async (_db, _org, module) => (module === 'wms' ? 'full' : 'locked'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['project-tasks/options', 'projects'],
    ['crm/accounts?q=Acme', 'crm'],
    ['crm/accounts?id=11111111-1111-4111-8111-111111111111', 'crm'],
  ])('refuses %s when the provider is locked or absent', async (path, provider) => {
    const res = await read(path);
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ success: false, code: 'ENTITLEMENT_MISSING' });
    expect(gate.access).toHaveBeenCalledWith(expect.anything(), gate.user.orgId, provider, provider + '.app');
    expect(gate.projects).not.toHaveBeenCalled();
    expect(gate.accounts).not.toHaveBeenCalled();
  });

  it('retains hidden capability discovery in the standalone client wizard', async () => {
    const res = await read('crm/accounts');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, data: { available: false } });
  });

  it('checks provider access before permission except for unfiltered discovery', async () => {
    gate.allowed.mockReturnValue(false);
    expect((await read('crm/accounts?q=Acme')).status).toBe(402);
    expect((await read('project-tasks/options')).status).toBe(402);
    expect((await read('crm/accounts')).status).toBe(403);
    gate.access.mockResolvedValue('full');
    expect((await read('crm/accounts?q=Acme')).status).toBe(403);
    expect(gate.accounts).not.toHaveBeenCalled();
  });

  it.each(['read_only', 'full'])('leaves %s picker restrictions to the scoped services', async (access) => {
    gate.access.mockResolvedValue(access);
    expect((await read('project-tasks/options')).status).toBe(200);
    expect((await read('crm/accounts?q=Acme')).status).toBe(200);
    expect(gate.projects).toHaveBeenCalledOnce();
    expect(gate.accounts).toHaveBeenCalledOnce();
  });
});

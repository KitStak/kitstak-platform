import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/auth/sso/status/route';

const mocks = vi.hoisted(() => ({
  platform: { name: 'platform' },
  tenant: vi.fn(async () => ({ name: 'workspace' })),
  session: vi.fn(),
  status: vi.fn(async () => ({ enabled: true, label: 'Company', enforced: true })),
  branding: vi.fn(async () => ({ loginMessage: 'Welcome' })),
}));
vi.mock('@/server/api/db', () => ({
  getPlatformDb: async () => mocks.platform,
  getTenantDbFor: mocks.tenant,
}));
vi.mock('@/server/auth/session', () => ({ getRequestSession: mocks.session, readCookie: () => null }));
vi.mock('@/server/auth/context', () => ({
  buildAuthContext: async (_db: unknown, user: unknown) => ({ user, restrictions: [] }),
}));
vi.mock('@/server/repositories/apps-sso', () => ({ ssoPublicStatus: mocks.status }));
vi.mock('@/server/repositories/apps-branding', () => ({ getBranding: mocks.branding }));

const request = () => GET(new NextRequest('https://example.invalid/api/auth/sso/status?tenantSchema=wms'));
const configured = { enabled: true, label: 'Company', enforced: true, loginMessage: 'Welcome' };

describe('public WMS SSO status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('DATABASE_URL', 'postgres://kitstak_wms.fixture@localhost/db');
    mocks.session.mockResolvedValue({ ok: false });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses neutral display defaults without reading a warehouse before sign-in', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { enabled: false, label: null, enforced: false, loginMessage: null },
    });
    expect(mocks.tenant).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.branding).not.toHaveBeenCalled();
  });

  it.each(['wms', 'wms_' + '1'.repeat(32)])(
    'uses the verified workspace %s for signed-in users',
    async (tenantSchema) => {
      mocks.session.mockResolvedValue({ ok: true, user: { id: 'user', orgId: 'org', tenantSchema } });
      expect(await (await request()).json()).toMatchObject({ data: configured });
      expect(mocks.tenant).toHaveBeenCalledWith(tenantSchema);
      expect(mocks.status).toHaveBeenCalledWith({ name: 'workspace' });
      expect(mocks.branding).toHaveBeenCalledWith({ name: 'workspace' });
    },
  );

  it('keeps unrestricted public branding and SSO policy', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://local@localhost/db');
    expect(await (await request()).json()).toMatchObject({ data: configured });
    expect(mocks.status).toHaveBeenCalledWith(mocks.platform);
    expect(mocks.branding).toHaveBeenCalledWith(mocks.platform);
  });

  it('propagates workspace repository errors to the route error handler', async () => {
    mocks.session.mockResolvedValue({ ok: true, user: { id: 'user', orgId: 'org', tenantSchema: 'wms' } });
    mocks.status.mockRejectedValueOnce(new Error('synthetic settings failure'));
    expect((await request()).status).toBe(500);
    expect(mocks.branding).not.toHaveBeenCalled();
  });
});

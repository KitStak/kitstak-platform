import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/tenancy/switch/route';
const m = vi.hoisted(() => ({ getSession: vi.fn(), setActiveOrganization: vi.fn(), orgs: vi.fn() }));
vi.mock('@/server/auth/auth', () => ({ getWmsAuth: async () => ({ api: m }) }));
vi.mock('@/server/api/db', () => ({ getPlatformDb: async () => ({}) }));
vi.mock('@/server/auth/session-store', () => ({ accessibleWmsOrgs: m.orgs }));
vi.mock('@/server/auth/rate-limit', () => ({
  hitRateLimit: async () => ({ allowed: true }),
  RATE_LIMITS: { mutation: {} },
}));
vi.mock('@/server/log', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
it('requires a fresh session and an allowed warehouse before changing organization', async () => {
  const orgId = crypto.randomUUID(),
    origin = 'https://qa.invalid';
  const post = (site = origin) =>
    POST(
      new NextRequest(origin + '/api/tenancy/switch', {
        method: 'POST',
        headers: { origin: site },
        body: JSON.stringify({ orgId }),
      }),
    );
  expect((await post('https://other.invalid')).status).toBe(403);
  expect(m.getSession).not.toHaveBeenCalled();
  m.getSession.mockResolvedValueOnce(null).mockResolvedValue({ user: { id: 'actor' }, session: {} });
  expect((await post()).status).toBe(401);
  expect(m.getSession).toHaveBeenCalledWith(expect.objectContaining({ query: { disableCookieCache: true } }));
  m.orgs.mockResolvedValueOnce([]).mockResolvedValue([{ orgId, name: 'Synthetic' }]);
  const denied = await post();
  expect(denied.status).toBe(404);
  expect(denied.headers.has('set-cookie')).toBe(false);
  expect(m.setActiveOrganization).not.toHaveBeenCalled();
  m.setActiveOrganization.mockResolvedValue({ headers: new Headers() });
  const ok = await post();
  expect(ok.status).toBe(200);
  expect(m.orgs).toHaveBeenCalledWith(expect.anything(), 'actor');
  expect(m.setActiveOrganization).toHaveBeenCalledOnce();
  expect(ok.headers.get('set-cookie')).toContain(orgId);
});

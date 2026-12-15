import { expect, it, vi } from 'vitest';
import { GET as me } from '@/app/api/v1/me/route';
import { GET as notifications } from '@/app/api/v1/notifications/route';
const h = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn() }));
vi.mock('@/server/session', () => ({ getApiContext: h.session }));
vi.mock('@/server/entitlements', () => ({ orgCrewAccess: async () => 'locked' }));
vi.mock('@/server/domain/notices', () => ({ listMyNotices: h.read }));
vi.mock('@/server/domain/access', () => ({ crewAccessFor: h.read }));
vi.mock('@/server/integrations/sibling', () => ({ siblingStates: h.read, siblingTableExists: h.read }));
it.each([
  ['me', me],
  ['notifications', notifications],
] as const)('%s checks session and workspace entitlement before reading', async (_, run) => {
  h.session.mockResolvedValueOnce(null).mockResolvedValue({ org: { id: crypto.randomUUID() } });
  const get = () => run(new Request('https://qa.invalid'), { params: Promise.resolve({}) });
  expect((await get()).status).toBe(401);
  expect((await get()).status).toBe(402);
  expect(h.read).not.toHaveBeenCalled();
});

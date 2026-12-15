import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  org: '11111111-1111-4111-8111-111111111111',
  session: vi.fn(),
  access: vi.fn(),
  read: vi.fn(),
}));
vi.mock('@/server/entitlements', () => ({ orgProjectsAccess: state.access }));
vi.mock('@/server/session', () => ({ getApiContext: state.session }));
vi.mock('@/server/domain', () => ({
  readAttachment: state.read,
  toDomainContext: () => ({ orgId: state.org }),
}));
vi.mock('@/server/domain/_shared', () => ({ toDomainContext: vi.fn() }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [] }));
import { GET } from './route';

const get = () =>
  GET(new Request('https://projects.example/api/v1/attachments/qa'), {
    params: Promise.resolve({ id: 'qa' }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  state.session.mockResolvedValue({ org: { id: state.org } });
  state.read.mockResolvedValue({
    name: 'qa.txt',
    bytes: Buffer.from('ok'),
    contentType: 'text/plain',
    sizeBytes: 2,
  });
});
it('denies a locked workspace before loading bytes or a blob URL', async () => {
  state.access.mockResolvedValue('locked');
  const response = await get();
  expect(response.status).toBe(402);
  expect(state.access).toHaveBeenCalledWith(state.org);
  expect(state.read).not.toHaveBeenCalled();
  expect(response.headers.has('location')).toBe(false);
});
it('requires an active session before checking the plan', async () => {
  state.session.mockResolvedValue(null);
  expect((await get()).status).toBe(401);
  expect(state.access).not.toHaveBeenCalled();
  expect(state.read).not.toHaveBeenCalled();
});
it.each(['read_only', 'full'])(
  'keeps authorized %s reads private and revalidates every request',
  async (level) => {
    state.access.mockResolvedValue(level);
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(state.read).toHaveBeenCalledWith({ orgId: state.org }, 'qa');
  },
);
it('prevents reuse of a cached storage redirect after a plan change', async () => {
  state.access.mockResolvedValue('read_only');
  state.read.mockResolvedValue({ redirectUrl: 'https://example.invalid/file' });
  const response = await get();
  expect(response.status).toBe(302);
  expect(response.headers.get('cache-control')).toContain('no-store');
});

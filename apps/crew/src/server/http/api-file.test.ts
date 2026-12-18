import { beforeEach, expect, it, vi } from 'vitest';
import { DomainError, forbidden } from '@/server/errors';
import { apiFileRoute } from './api';

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  auditDenied: vi.fn(),
  plan: vi.fn(),
  permission: vi.fn(),
}));
vi.mock('@/server/session', () => ({ getApiContext: mocks.context, auditDenied: mocks.auditDenied }));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: mocks.plan }));
vi.mock('@/server/request-permission', () => ({ requirePermission: mocks.permission }));
vi.mock('@/server/db/scope', () => ({ withOrg: (_org: string, run: () => unknown) => run() }));
const handler = vi.fn(async () => ({
  fileName: 'test',
  contentType: 'text/plain',
  body: new Uint8Array([1]),
}));
const download = apiFileRoute(handler, { permission: ['crew:read', 'self:read'] });
const get = () =>
  download(new Request('https://crew.kitstak.test/api/v1/files/test'), { params: Promise.resolve({}) });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({
    org: { id: 'org', slug: 'org' },
    user: { id: 'reader', name: 'Test' },
    orgRole: 'member',
  });
});
it('conceals inaccessible card copies before loading a file', async () => {
  mocks.permission.mockRejectedValue(forbidden());
  const response = await get();
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  expect(mocks.auditDenied).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});
it('keeps session and plan failures separate from file access', async () => {
  mocks.context.mockResolvedValueOnce(null).mockRejectedValueOnce(forbidden());
  expect((await get()).status).toBe(401);
  expect((await get()).status).toBe(403);
  mocks.plan.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Locked'));
  expect((await get()).status).toBe(402);
  expect(mocks.permission).not.toHaveBeenCalled();
  expect(mocks.auditDenied).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});
it('audits an explicit file handler refusal for the verified reader once', async () => {
  handler.mockRejectedValueOnce(forbidden());
  expect((await get()).status).toBe(403);
  expect(mocks.auditDenied).toHaveBeenCalledTimes(1);
  expect(mocks.auditDenied).toHaveBeenCalledWith(
    expect.objectContaining({
      org: expect.objectContaining({ id: 'org' }),
      user: expect.objectContaining({ id: 'reader' }),
    }),
  );
});
it('runs the file handler only after the permission check', async () => {
  const response = await get();
  expect(response.status).toBe(200);
  expect(mocks.permission).toHaveBeenCalledWith(expect.objectContaining({ userId: 'reader' }), [
    'crew:read',
    'self:read',
  ]);
  expect(handler).toHaveBeenCalledTimes(1);
});

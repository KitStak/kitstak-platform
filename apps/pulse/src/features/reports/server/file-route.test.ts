import { beforeEach, expect, it, vi } from 'vitest';
import { forbidden } from '@/server/errors';
import { fileRoute } from './file-route';

const session = vi.hoisted(() => ({ getApiContext: vi.fn(), auditDenied: vi.fn() }));
const permission = vi.hoisted(() => vi.fn());
vi.mock('@/server/session', () => session);
vi.mock('@/server/request-permission', () => ({ requirePermission: permission }));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: vi.fn() }));
vi.mock('@/server/domain/deleted', () => ({ assertAddressRefsReadable: vi.fn() }));

const reader = {
  org: { id: 'workspace', slug: 'example' },
  user: { id: 'reader', name: 'Reader' },
  orgRole: 'member',
};
const handler = vi.fn();
const download = fileRoute(handler, { permission: 'money:read' });
const get = () =>
  download(new Request('https://pulse.kitstak.test/api/v1/export/jobs.csv'), { params: Promise.resolve({}) });

beforeEach(() => {
  vi.resetAllMocks();
  session.getApiContext.mockResolvedValue(reader);
});

it('audits a permission refusal before loading the report', async () => {
  permission.mockRejectedValueOnce(forbidden());
  const response = await get();
  expect(response.status).toBe(403);
  expect(handler).not.toHaveBeenCalled();
  expect(session.auditDenied).toHaveBeenCalledExactlyOnceWith(reader);
});

it('preserves a returned denial and audits it once', async () => {
  const refused = new Response(null, { status: 403 });
  handler.mockResolvedValueOnce(refused);
  expect(await get()).toBe(refused);
  expect(session.auditDenied).toHaveBeenCalledExactlyOnceWith(reader);
});

it('skips unverified requests and successful downloads', async () => {
  session.getApiContext.mockRejectedValueOnce(forbidden());
  expect((await get()).status).toBe(403);
  const file = new Response('csv');
  handler.mockResolvedValueOnce(file);
  expect(await get()).toBe(file);
  expect(session.auditDenied).not.toHaveBeenCalled();
});

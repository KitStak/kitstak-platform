import { expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  session: vi.fn(),
  clear: vi.fn(),
  execute: vi.fn(),
  job: vi.fn(async () => ({ errors: [] })),
  env: { CRON_SECRET: 'test-only', NODE_ENV: 'production' },
}));
vi.mock('@/server/session', () => ({ getSessionFromHeaders: h.session }));
vi.mock('@/server/db', () => ({ db: { execute: h.execute } }));
vi.mock('@/server/search/picks', () => ({ clearHistory: h.clear, recordPick: vi.fn() }));
vi.mock('@/server/search/context', () => ({ errorTag: () => 'error' }));
vi.mock('@/server/orgs', () => ({ listUserOrgs: async () => [], resolveActiveOrg: async () => null }));
vi.mock('@/server/env', () => ({ env: h.env }));
vi.mock('@kitstak/billing/server', () => ({ enforceRateLimit: async () => true }));
vi.mock('@kitstak/billing/jobs', () => ({ runBillingTick: h.job }));
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: () => ({}) }));
vi.mock('@/app/api/billing/jobs/mail-env', () => ({ mailEnv: () => ({}) }));
import { POST as feedback } from '@/app/api/ask/feedback/route';
import { POST as history } from '@/app/api/search/history/route';
import { POST as log } from '@/app/api/search/log/route';
import * as billing from '@/app/api/billing/jobs/tick/route';
const url = 'https://qa.invalid';
function post(data: unknown, origin = url) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(data),
  });
}
it.each([
  ['feedback', feedback],
  ['history', history],
  ['log', log],
] as const)('%s requires the right origin and session', async (_, run) => {
  h.session.mockReset().mockResolvedValue(null);
  expect((await run(post({}, 'https://other.invalid'))).status).toBe(403);
  expect(h.session).not.toHaveBeenCalled();
  expect((await run(post({}))).status).toBe(401);
});
it('clears only the signed-in user and refuses a fabricated organization', async () => {
  const id = crypto.randomUUID();
  h.session.mockResolvedValue({ user: { id } });
  expect((await history(post({ userId: crypto.randomUUID() }))).status).toBe(200);
  expect(h.clear).toHaveBeenCalledWith(expect.anything(), id);
  expect((await log(post({ q: 'blue', count: 1, picked: null, orgId: crypto.randomUUID() }))).status).toBe(
    403,
  );
  expect(h.execute).not.toHaveBeenCalled();
  expect((await feedback(post({ id: crypto.randomUUID(), helpful: true }))).status).toBe(200);
  expect(h.execute).toHaveBeenCalledOnce();
});
it.each(['GET', 'POST'] as const)('billing %s refuses invalid credentials before running', async (method) => {
  h.job.mockClear();
  const run = billing[method];
  expect((await run(new Request(url, { method }))).status).toBe(401);
  expect(h.job).not.toHaveBeenCalled();
  expect(
    (await run(new Request(url, { method, headers: { authorization: 'Bearer test-only' } }))).status,
  ).toBe(200);
  expect(h.job).toHaveBeenCalledOnce();
});

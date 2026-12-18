import { beforeEach, expect, it, vi } from 'vitest';
import { POST as webhook } from './webhooks/stripe/route';
import { POST as testWebhook } from './webhooks/test/route';
import { GET, POST } from './jobs/tick/route';

const mocks = vi.hoisted(() => ({
  env: { NODE_ENV: 'production', CRON_SECRET: 'fixture-only', DATABASE_URL: '' },
  tick: vi.fn(async () => ({ errors: [] })),
  process: vi.fn(async () => ({ status: 200, result: 'duplicate' })),
  rt: vi.fn(() => ({ mode: 'stripe_test' })),
}));
vi.mock('@/server/env', () => ({ env: mocks.env }));
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: mocks.rt }));
vi.mock('@kitstak/billing/jobs', () => ({ runBillingTick: mocks.tick }));
vi.mock('@kitstak/billing/server', () => ({ processWebhook: mocks.process }));
const job = (token = 'fixture-only') =>
  new Request('https://test.invalid/tick', { headers: { authorization: 'Bearer ' + token } });
const raw = '{ "id":"evt_fixture" }\n';
const event = () =>
  new Request('https://test.invalid/event', {
    method: 'POST',
    headers: { 'stripe-signature': 'signed' },
    body: raw,
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.DATABASE_URL = 'postgres://kitstak_portal.fixture@example.invalid/postgres';
});
it('never starts restricted billing jobs or consumes webhooks inside Portal', async () => {
  expect((await GET(job('wrong'))).status).toBe(401);
  expect((await GET(job())).status).toBe(503);
  expect((await POST(job())).status).toBe(503);
  expect((await webhook(event())).status).toBe(503);
  expect((await testWebhook(event())).status).toBe(404);
  expect(mocks.rt).not.toHaveBeenCalled();
  expect(mocks.tick).not.toHaveBeenCalled();
  expect(mocks.process).not.toHaveBeenCalled();
});
it('leaves legacy installations on their existing signed processor', async () => {
  mocks.env.DATABASE_URL = 'postgres://legacy@example.invalid/postgres';
  expect((await GET(job())).status).toBe(200);
  expect((await webhook(event())).status).toBe(200);
  expect(mocks.process).toHaveBeenCalledWith(expect.anything(), { rawBody: raw, signature: 'signed' });
});

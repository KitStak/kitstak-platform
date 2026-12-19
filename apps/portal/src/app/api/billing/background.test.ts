import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as webhook } from './webhooks/stripe/route';
import { POST as testWebhook } from './webhooks/test/route';
import { GET, POST } from './jobs/tick/route';
import configuration from '../../../../next.config';
import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants';

const mocks = vi.hoisted(() => ({
  connected: vi.fn(),
  marker: 'legacy',
  env: { NODE_ENV: 'production', CRON_SECRET: 'fixture-only', DATABASE_URL: '' },
  tick: vi.fn(async () => ({ errors: [] })),
  process: vi.fn(async () => ({ status: 200, result: 'duplicate' })),
  verify: vi.fn(),
  rt: vi.fn(() => ({ mode: 'stripe_test', gateway: { verifyWebhook: mocks.verify } })),
}));
vi.mock('@/server/db', () => ({
  getPool: () => {
    throw Error('application pool unavailable');
  },
}));
vi.mock('@kitstak/db/client-pg', () => ({
  createPgPool: (url: string, options: { max: number }) => {
    expect(options.max).toBe(1);
    expect(url).toBe(mocks.env.DATABASE_URL);
    return {
      connect: async () => {
        mocks.connected();
        return {
          query: async (sql: string) => ({
            rows: [{ ok: !sql.includes('progress') || mocks.marker === 'legacy' }],
          }),
          release: vi.fn(),
        };
      },
    };
  },
}));
afterEach(() => vi.unstubAllEnvs());
it('requires a consumer attestation only at production build and redacts malformed URLs', () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('BILLING_CONSUMER', 'worker');
  vi.stubEnv('BILLING_CUTOVER_VERIFIED', '');
  const build = () => configuration(PHASE_PRODUCTION_BUILD);
  for (const value of ['', 'synthetic-invalid-target', 'postgres://%xx@example.invalid/postgres']) {
    vi.stubEnv('DATABASE_URL', value);
    expect(build).toThrow(/^Billing cutover requires a valid database target$/);
    expect(() => configuration(PHASE_PRODUCTION_SERVER)).not.toThrow();
  }
  vi.stubEnv('DATABASE_URL', 'postgres://kitstak_portal.fixture@example.invalid/postgres');
  expect(build).toThrow('cutover must be verified');
  vi.stubEnv('BILLING_CUTOVER_VERIFIED', 'legacy:' + 'a'.repeat(40));
  expect(build).toThrow('cutover must be verified');
  vi.stubEnv('BILLING_CUTOVER_VERIFIED', 'worker:' + 'a'.repeat(40));
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'b'.repeat(40));
  expect(build).not.toThrow();
});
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
  vi.stubEnv('BILLING_CONSUMER', 'legacy');
  mocks.marker = 'legacy';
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
  expect(mocks.connected).not.toHaveBeenCalled();
});
it('requires an explicit matching database marker and never falls back to legacy', async () => {
  mocks.env.DATABASE_URL = 'postgres://legacy@example.invalid/postgres';
  for (const selected of ['', 'worker', 'legacy']) {
    vi.stubEnv('BILLING_CONSUMER', selected);
    mocks.marker = 'worker';
    expect((await GET(job())).status).toBe(503);
    expect((await webhook(event())).status).toBe(503);
  }
  expect(mocks.connected).toHaveBeenCalledTimes(2);
  expect(mocks.process).not.toHaveBeenCalled();
  expect(mocks.tick).not.toHaveBeenCalled();
});
it('leaves legacy installations on their existing signed processor', async () => {
  mocks.env.DATABASE_URL = 'postgres://legacy@example.invalid/postgres';
  expect((await GET(job())).status).toBe(200);
  expect((await webhook(event())).status).toBe(200);
  expect(mocks.process).toHaveBeenCalledWith(expect.anything(), { rawBody: raw, signature: 'signed' });
});

it('refuses bad Stripe signatures before acquiring any database connection', async () => {
  mocks.env.DATABASE_URL = 'postgres://legacy@example.invalid/postgres';
  mocks.verify.mockImplementationOnce(() => {
    throw Error('invalid');
  });
  expect((await webhook(event())).status).toBe(400);
  expect(mocks.verify).toHaveBeenCalledWith(raw, 'signed');
  expect(mocks.connected).not.toHaveBeenCalled();
  expect(mocks.process).not.toHaveBeenCalled();
});

import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
const t = vi.hoisted(() => ({
  decide: vi.fn(),
  record: vi.fn(),
  open: vi.fn(async () => null),
  allow: vi.fn(() => true),
}));
vi.mock('@/server/domain/estimate-links', () => ({
  decidePublicEstimate: t.decide,
  openPublicEstimate: t.open,
}));
vi.mock('@/server/domain/public-links', () => ({ openPublicInvoice: t.open }));
vi.mock('@/server/domain/sync-remote', () => ({ recordWebhook: t.record }));
vi.mock('@/server/env', () => ({ env: { QBO_WEBHOOK_VERIFIER: 'test-only' } }));
vi.mock('@/server/http/rate-limit', () => ({
  allowRequest: t.allow,
  clientAddress: () => 'test',
  PUBLIC_LIMIT: { max: 1, windowMs: 1000 },
}));
vi.mock('@/server/http/api', () => ({ fileResponse: vi.fn() }));
vi.mock('@/server/pdf/invoice', () => ({ renderInvoicePdf: vi.fn() }));
vi.mock('@/server/domain/invoice-document', () => ({}));
vi.mock('@/server/domain/estimate-document', () => ({}));
import { POST as answer } from '@/app/api/v1/public/estimates/[token]/answer/route';
import { GET as estimatePdf } from '@/app/api/v1/public/estimates/[token]/pdf/route';
import { GET as invoicePdf } from '@/app/api/v1/public/invoices/[token]/pdf/route';
import { GET as invoice } from '@/app/api/v1/public/invoices/[token]/route';
import { POST as webhook } from '@/app/api/v1/webhooks/qbo/route';
const url = 'https://qa.invalid',
  ctx = { params: Promise.resolve({ token: 'test-link' }) };
it.each([
  ['invoice', invoice],
  ['invoice PDF', invoicePdf],
  ['estimate PDF', estimatePdf],
] as const)('%s refuses a missing link without disclosing data', async (_, run) => {
  t.open.mockClear();
  t.allow.mockReturnValueOnce(false);
  expect((await run(new Request(url), ctx)).status).toBe(429);
  expect(t.open).not.toHaveBeenCalled();
  const response = await run(new Request(url), ctx);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('test-link');
  expect(t.open).toHaveBeenCalledOnce();
});
it('blocks cross-site estimate answers before applying a decision', async () => {
  const post = (headers: HeadersInit) =>
    answer(
      new Request(url, { method: 'POST', body: JSON.stringify({ decision: 'accepted' }), headers }),
      ctx,
    );
  expect((await post({ origin: 'https://elsewhere.invalid' })).status).toBe(403);
  expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect(t.decide).not.toHaveBeenCalled();
  expect((await post({ origin: url })).status).toBe(200);
  expect(t.decide).toHaveBeenCalledWith('test-link', expect.objectContaining({ decision: 'accepted' }));
});
it('records only a correctly signed webhook body', async () => {
  const body = '{}',
    signature = createHmac('sha256', 'test-only').update(body).digest('base64');
  const send = (payload: string) =>
    webhook(new Request(url, { method: 'POST', headers: { 'intuit-signature': signature }, body: payload }));
  expect((await send('[]')).status).toBe(401);
  expect(t.record).not.toHaveBeenCalled();
  expect((await send(body)).status).toBe(200);
  expect(t.record).toHaveBeenCalledWith({});
});

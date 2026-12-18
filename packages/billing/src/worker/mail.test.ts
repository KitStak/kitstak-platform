import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { it, expect, vi } from 'vitest';
import { deliverQueuedEmails } from '../emails/deliver';
import { SAMPLE_EMAIL_PAYLOADS } from '../emails/samples';
import type { BillingDb } from '../server/db';

const env: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  RESEND_API_KEY: 'synthetic-only',
  EMAIL_FROM: 'billing@example.invalid',
  EMAIL_CUSTOMER_SENDS: 'on',
};
const now = new Date('2026-12-18T12:00:00Z');
function fixture(count: number) {
  const claims = Array.from({ length: count }, (_, i) => ({
    id: '00000000-0000-4000-8000-00000000000' + i,
    org_id: null,
    to_email: 'user@example.invalid',
    template: 'plan_ended',
    payload: SAMPLE_EMAIL_PAYLOADS.plan_ended,
    dedupe_key: 'fixture-' + i,
    attempts: 3,
  }));
  const execute = vi.fn(async (_statement: SQL) => ({ rows: claims }));
  const set = vi.fn((_patch: unknown) => ({ where: async () => undefined }));
  const db = { execute, update: () => ({ set }) } as unknown as BillingDb;
  return { claims, execute, set, db };
}

it('returns only the untouched tail after a deadline refusal on the last allowed attempt', async () => {
  const { claims, execute, set, db } = fixture(3);
  const fetch = vi.fn(async () => ({ status: 200, text: async () => '{"id":"sent"}' }));
  const beforeSend = vi.fn(async () => {
    if (fetch.mock.calls.length) throw Error('Expired billing turn');
  });
  expect(await deliverQueuedEmails(db, { env, now, fetch, beforeSend })).toEqual({
    sent: 1,
    failed: 0,
    skipped: 2,
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'sent' }));
  expect(execute).toHaveBeenCalledTimes(2);
  const refund = new PgDialect().sqlToQuery(execute.mock.calls[1]![0]);
  expect(refund.sql).toContain('attempts=e.attempts-1');
  expect(refund.sql).toContain("e.status='queued' AND e.attempts=pending.attempts");
  expect(refund.params).toEqual([
    now.toISOString(),
    claims[1]!.id,
    3,
    claims[2]!.id,
    3,
    '2026-12-18T12:05:00.000Z',
  ]);
});

it('retains the attempt if a provider request started and the acknowledgment was lost', async () => {
  const { execute, set, db } = fixture(1);
  const fetch = vi.fn(async () => {
    throw Error('lost acknowledgment');
  });
  expect(await deliverQueuedEmails(db, { env, now, fetch, beforeSend: async () => {} })).toEqual({
    sent: 0,
    failed: 1,
    skipped: 0,
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
});

it('preserves customer audience restrictions even when provider settings are complete', async () => {
  const { db } = fixture(1);
  const fetch = vi.fn(async () => ({ status: 200, text: async () => '{}' }));
  expect(await deliverQueuedEmails(db, { env: { ...env, EMAIL_CUSTOMER_SENDS: 'off' }, now, fetch })).toEqual(
    { sent: 0, failed: 1, skipped: 0 },
  );
  expect(fetch).not.toHaveBeenCalled();
});

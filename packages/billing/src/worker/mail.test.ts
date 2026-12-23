import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { it, expect, vi } from 'vitest';
import { deliverQueuedEmails, sendEmailNow } from '../emails/deliver';
import { SAMPLE_EMAIL_PAYLOADS } from '../emails/samples';
import type { BillingDb } from '../server/db';
import type { FetchLike } from '../emails/provider';

const env: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  RESEND_API_KEY: 'synthetic-only',
  EMAIL_FROM: 'billing@example.invalid',
  EMAIL_CUSTOMER_SENDS: 'on',
};
const now = new Date('2026-12-18T12:00:00Z');
it('queues immediate mail without claiming or recording a successful delivery while held', async () => {
  const fetch = vi.fn<FetchLike>();
  const returning = vi.fn(async () => [{ id: 'held' }]);
  const db = {
    insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning }) }) }),
  } as unknown as BillingDb;
  const result = await sendEmailNow(
    db,
    {
      orgId: null,
      to: 'fixture@example.invalid',
      template: 'plan_ended',
      payload: SAMPLE_EMAIL_PAYLOADS.plan_ended,
      dedupeKey: 'hold',
    },
    { env: { ...env, KITSTAK_MAIL_HOLD: '1' }, now, fetch },
  );
  expect(returning).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ ok: false, provider: 'none' });
  expect(fetch).not.toHaveBeenCalled();
});
it('counts held mail without claiming rows, spending attempts or invoking a provider', async () => {
  const fetch = vi.fn<FetchLike>();
  const db = {
    select: () => ({ from: () => ({ where: async () => [{ count: 3 }] }) }),
  } as unknown as BillingDb;
  const report = await deliverQueuedEmails(db, { env: { ...env, KITSTAK_MAIL_HOLD: '1' }, now, fetch });
  expect(report).toEqual({ sent: 0, failed: 0, skipped: 3 });
  expect(fetch).not.toHaveBeenCalled();
});
function fixture(count: number) {
  const claims = Array.from({ length: count }, (_, i) => ({
    id: '00000000-0000-4000-8000-00000000000' + i,
    org_id: null,
    to_email: 'user@example.invalid',
    template: 'plan_ended',
    payload: SAMPLE_EMAIL_PAYLOADS.plan_ended,
    dedupe_key: 'fixture-' + i,
    attempts: 3,
    lease: '2026-12-18 12:05:00+00',
  }));
  const execute = vi.fn(async (_statement: SQL) => ({ rows: claims }));
  // An update can be awaited as it is, or asked which rows it changed.
  const set = vi.fn((_patch: unknown) => ({
    where: () => Object.assign(Promise.resolve(), { returning: async () => [{ id: 'changed' }] }),
  }));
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

it('reuses the exact provider idempotency key and message after an ambiguous delivery', async () => {
  const { db, claims, set } = fixture(1);
  const attempts: Array<{ key: string | undefined; body: string }> = [];
  const fetch: FetchLike = async (_url, init) => {
    attempts.push({ key: init.headers['Idempotency-Key'], body: init.body });
    if (attempts.length === 1) throw Error('response lost');
    return { status: 200, text: async () => '{"id":"same-message"}' };
  };
  claims[0]!.attempts = 1;
  await deliverQueuedEmails(db, { now, env, fetch });
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'queued' }));
  claims[0]!.attempts = 2;
  await deliverQueuedEmails(db, { now: new Date(now.getTime() + 300000), env, fetch });
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.key).toBeTruthy();
  expect(attempts[0]).toEqual(attempts[1]);
  expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'sent' }));
});

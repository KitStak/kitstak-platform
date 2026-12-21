import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { deliverQueuedEmails, resolveEmailProvider } from '../emails/index';
import { runBillingTick, type TickReport } from '../jobs/index';
import type { BillingRuntime } from '../server/db';
import { runForOrg } from '@kitstak/db/request-pool';
export type Dispatch = {
  signal?: AbortSignal;
  verify?: () => Promise<void>;
  query: (sql: string, params?: string[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

async function claim(
  session: Dispatch,
  token: string,
  operation: 'start' | 'next' | 'defer' | 'finish' | 'check',
) {
  const { rows } = await session.query('select kitstak_billing_worker.claim($1::uuid,$2) as id', [
    token,
    operation,
  ]);
  const id = rows[0]?.id;
  return typeof id === 'string' ? id : null;
}

export async function runScopedTick(
  rt: BillingRuntime,
  env: NodeJS.ProcessEnv,
  session: Dispatch,
  now = Date.now,
): Promise<TickReport> {
  const started = now();
  const token = randomUUID();
  const totals = {
    emails: { sent: 0, failed: 0, skipped: 0 },
    reminders: 0,
    reconciled: 0,
    testRenewals: 0,
    errors: [] as string[],
  };
  // At most 20 organizations, each with a single subscription PK, and 50 mails
  // per tick. Never start a second tenant once the time or mail budget runs out.
  let remaining = 50;
  let lastDelivery = 0;
  const paced = resolveEmailProvider(env) === 'resend';
  let activeId: string | null = null;
  const fence = async () => {
    session.signal?.throwIfAborted();
    if (
      now() - started >= 45_000 ||
      !activeId ||
      (await claim(session, token, 'check')) !== activeId ||
      now() - started >= 45_000
    )
      throw new Error('Expired billing turn');
    session.signal?.throwIfAborted();
  };
  const guarded = {
    ...rt,
    gateway:
      rt.gateway &&
      new Proxy(rt.gateway, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          if (typeof value !== 'function' || key === 'verifyWebhook') return value;
          return async (...args: unknown[]) => {
            await fence();
            return Reflect.apply(value, target, args);
          };
        },
      }),
  };
  const deliver = async (maximum: number) => {
    if (!remaining) return;
    if (paced && lastDelivery) await pause(Math.max(0, 550 - (now() - lastDelivery)));
    const limit = Math.min(remaining, maximum, Math.floor((45_000 - (now() - started)) / 550));
    if (limit < 1) {
      totals.errors.push('Email delivery reached its time limit.');
      return;
    }
    // A partial provider failure cannot free the same budget a second time.
    const reserved = remaining;
    remaining = 0;
    try {
      await fence();
      const result = await deliverQueuedEmails(rt.db, {
        limit,
        now: rt.now(),
        env,
        beforeSend: fence,
        fetch: async (url, init) => {
          const timeout = AbortSignal.timeout(Math.max(1, Math.min(8000, 45000 - (now() - started))));
          const signals = [timeout];
          if (session.signal) signals.push(session.signal);
          if (init.signal) signals.push(init.signal);
          return fetch(url, {
            ...init,
            redirect: 'error',
            signal: AbortSignal.any(signals),
          });
        },
      });
      if (result.failed || result.skipped) totals.errors.push('Email delivery requires review.');
      totals.emails.sent += result.sent;
      totals.emails.failed += result.failed;
      totals.emails.skipped += result.skipped;
      if (result.sent + result.failed) lastDelivery = now();
      if (!result.skipped) remaining = Math.max(0, reserved - result.sent - result.failed);
    } catch {
      totals.errors.push('Scoped email delivery failed.');
    }
  };
  let active = false;
  let claimed = false;
  try {
    for (let i = 0; i < 20 && remaining > 0 && now() - started < 40_000; i++) {
      const id = await claim(session, token, i === 0 ? 'start' : 'next');
      activeId = id;
      active = !!id;
      if (!id) break;
      claimed = true;
      const failures = totals.errors.length;
      try {
        await runForOrg(id, async () => {
          await deliver(50);
          for (const step of ['reminders', 'reconcile', 'test'] as const) {
            if (step === 'test' && rt.mode !== 'test_gateway') continue;
            await fence();
            const report = await runBillingTick(guarded, { env, only: [step] });
            totals.reminders += report.reminders;
            totals.reconciled += report.reconciled;
            totals.testRenewals += report.testRenewals;
            if (report.errors.length) totals.errors.push('A scoped billing step failed.');
            if ((report.reminders || report.reconciled || report.testRenewals) && now() - started < 25_000)
              await deliver(15);
          }
        });
      } catch {
        totals.errors.push('Workspace dispatch failed.');
      }
      if (totals.errors.length > failures) await claim(session, token, 'defer');
    }
  } finally {
    if (active) await claim(session, token, 'finish');
  }
  if (!claimed) totals.errors.push('No billing workspace claimed.');
  return { ...totals, tookMs: now() - started };
}

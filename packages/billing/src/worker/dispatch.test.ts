import { beforeEach, describe, it, expect, vi } from 'vitest';
import { requestOrg } from '@kitstak/db/request-pool';
import type { BillingRuntime } from '../server/db';
import type { DeliverOptions } from '../emails/deliver';
import { runScopedTick } from './dispatch';
import { createWorker } from './handler';

const actions = vi.hoisted(() => ({
  run: vi.fn(async () => ({ reminders: 0, reconciled: 0, testRenewals: 0, errors: [] as string[] })),
  deliver: vi.fn(async (_db?: unknown, _options?: DeliverOptions) => ({ sent: 1, failed: 0, skipped: 0 })),
  apply: vi.fn(async () => ({ status: 200, result: 'processed' })),
}));
vi.mock('../jobs/index', () => ({ runBillingTick: actions.run }));
vi.mock('../emails/index', () => ({
  deliverQueuedEmails: actions.deliver,
  resolveEmailProvider: () => 'outbox',
}));
vi.mock('../server/webhook', () => ({ applyVerifiedEvent: actions.apply }));

const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
const env = {
  NODE_ENV: 'production',
  BILLING_WORKER_CRON_SECRET: 'synthetic-local-scheduler-test-only',
} as NodeJS.ProcessEnv;
const input = {
  id: 'evt_A',
  type: 'invoice.paid',
  customerId: 'cus_A',
  orgId: null as string | null,
  platformMode: 'stripe_test',
  payload: { id: 'evt_A' },
};
const raw = '{ "id": "evt_A" }\n';
function fixture() {
  const state = {
    event: { ...input, checkoutSessionId: null as string | null },
    ids: [...ids],
    inspect: 'bound:' + ids[0],
    mapping: ids[0]!,
    valid: true,
    pending: null as string | null,
    held: 0,
    alerts: 0,
    ready: false,
    failClaim: false,
    failReceipt: false,
    saturated: false,
  };
  let current: string | null = null;
  const query = vi.fn(
    async (sql: string, params?: string[]): Promise<{ rows: Record<string, unknown>[] }> => {
      const arg = params?.[1];
      if (sql.includes('.claim')) {
        if (state.failClaim) throw Error('lost');
        if (arg === 'start' || arg === 'next') current = state.ids.shift() ?? null;
        if (arg === 'finish') current = null;
        return { rows: [{ id: state.valid ? current : null }] };
      }
      if (sql.includes('.ignore_unbound')) return { rows: [{ result: state.inspect }] };
      if (sql.includes('.customer_workspace')) return { rows: [{ id: state.mapping }] };
      if (sql.includes('.event_work')) {
        if (params?.[0] === 'attempt' || params?.[0] === 'verified') {
          state.ready = params[0] === 'verified';
          return { rows: [{ result: params[0] }] };
        }
        if (params?.[0] === 'done' && state.failReceipt) throw Error('acknowledgment lost');
        if (params?.[0] === 'hold') {
          state.held++;
          if (state.saturated) return { rows: [{ result: 'quarantine' }] };
        }
        if (params?.[0] === 'next') {
          const id = state.pending;
          state.pending = null;
          return { rows: [{ result: id }] };
        }
        return { rows: [{ result: params?.[0] === 'alerts' ? String(state.alerts) : 'done' }] };
      }
      throw Error('unexpected statement');
    },
  );
  const verify = vi.fn((bytes: string, signature: string) => {
    if (bytes !== raw || signature !== 'signed') throw Error('invalid');
    return state.event;
  });
  const retrieve = vi.fn(async () => state.event);
  const checkout = vi.fn(async () => ({ id: 'cs_A', status: 'expired', orgId: ids[0], customerId: 'cus_A' }));
  const rt = {
    mode: 'stripe_test',
    now: () => new Date(0),
    gateway: { kind: 'stripe', verifyWebhook: verify, retrieveEvent: retrieve, getCheckoutSession: checkout },
  } as unknown as BillingRuntime;
  const alert = vi.fn();
  const handle = createWorker({ env, rt, alert, useSession: async (_tick, fn) => fn({ query }) });
  const event = (signature = 'signed') =>
    handle(
      new Request('https://fixture.invalid/api/billing/webhooks/stripe', {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body: raw,
      }),
    );
  const tick = (token = env.BILLING_WORKER_CRON_SECRET) =>
    handle(
      new Request('https://fixture.invalid/api/billing/jobs/tick', {
        headers: { authorization: 'Bearer ' + token },
      }),
    );
  return { rt, state, query, verify, checkout, retrieve, alert, event, tick };
}
beforeEach(() => vi.clearAllMocks());
describe('isolated worker', () => {
  it('refuses missing authorization and a wrong signature before discovery', async () => {
    const x = fixture();
    expect((await x.tick('wrong')).status).toBe(401);
    expect((await x.event('wrong')).status).toBe(400);
    expect(x.verify).toHaveBeenCalledWith(raw, 'wrong');
    expect(x.query).not.toHaveBeenCalled();
  });
  it('rejects unknown or cross-mode events before dispatch', async () => {
    const x = fixture();
    x.state.event.platformMode = 'live';
    expect((await x.event()).status).toBe(503);
    expect(x.query).not.toHaveBeenCalled();
  });
  it('runs bounded jobs in each separate tenant and clears scope', async () => {
    const x = fixture();
    const seen: string[] = [];
    actions.run.mockImplementation(async () => {
      seen.push(requestOrg()!);
      return { errors: [], reminders: 0, reconciled: 1, testRenewals: 0 };
    });
    expect((await x.tick()).status).toBe(200);
    expect(seen).toEqual(ids.flatMap((id) => [id, id]));
    expect(requestOrg()).toBeUndefined();
    actions.run.mockReset();
  });
  it('rejects an empty or cooldown tick and requires a fresh successful claim', async () => {
    const x = fixture();
    expect(await (await x.tick()).json()).toMatchObject({ ok: true });
    expect(x.state.ready).toBe(true);
    expect(await (await x.tick()).json()).toMatchObject({
      ok: false,
      errors: ['No billing workspace claimed.'],
    });
    expect(x.state.ready).toBe(false);
    x.state.ids = [...ids];
    expect(await (await x.tick()).json()).toMatchObject({ ok: true });
    expect(x.state.ready).toBe(true);
  });
  it('clears the previous success before a failed workspace or interrupted attempt', async () => {
    const x = fixture();
    x.state.ready = true;
    actions.run.mockRejectedValueOnce(Error('unavailable'));
    expect(await (await x.tick()).json()).toMatchObject({ ok: false });
    expect(x.state.ready).toBe(false);
    x.state.ready = true;
    x.state.failClaim = true;
    expect((await x.tick()).status).toBe(503);
    expect(x.state.ready).toBe(false);
  });
  it('bounds a page and releases its lease', async () => {
    const x = fixture();
    x.state.ids = Array.from({ length: 35 }, (_, i) => String(i));
    await x.tick();
    expect(actions.run).toHaveBeenCalledTimes(40);
    expect(x.query.mock.calls.some(([, p]) => p?.[1] === 'finish')).toBe(true);
  });
  it('retries a partial provider failure without reusing its budget', async () => {
    const x = fixture();
    actions.deliver.mockRejectedValueOnce(Error('private'));
    const result = await (await x.tick()).text();
    expect(result).not.toContain('private');
    expect(actions.deliver).toHaveBeenCalledOnce();
    expect(x.alert).toHaveBeenCalled();
    expect(x.query.mock.calls.some(([, p]) => p?.[1] === 'defer')).toBe(true);
  });
  it('charges a counted failure once and lets the next workspace use the remaining budget', async () => {
    const x = fixture();
    const seen: Array<[string | undefined, number | undefined]> = [];
    actions.deliver
      .mockImplementationOnce(async (_db, options) => {
        seen.push([requestOrg(), options?.limit]);
        return { sent: 0, failed: 1, skipped: 0 };
      })
      .mockImplementationOnce(async (_db, options) => {
        seen.push([requestOrg(), options?.limit]);
        return { sent: 1, failed: 0, skipped: 0 };
      });
    expect(await (await x.tick()).json()).toMatchObject({ ok: false });
    expect(seen).toEqual([
      [ids[0], 50],
      [ids[1], 49],
    ]);
    expect(x.state.ready).toBe(false);
    expect(x.query.mock.calls.filter(([, args]) => args?.[1] === 'defer')).toHaveLength(1);
  });
  it('enforces one mail budget for the complete tick', async () => {
    const x = fixture();
    actions.deliver.mockResolvedValueOnce({ sent: 49, failed: 1, skipped: 0 });
    await x.tick();
    expect(actions.deliver).toHaveBeenCalledOnce();
  });
  it('alerts on skipped mail and stops claiming mail for this tick', async () => {
    const x = fixture();
    actions.deliver.mockResolvedValueOnce({ sent: 0, failed: 0, skipped: 1 });
    expect(await (await x.tick()).json()).toMatchObject({ ok: false, emails: { skipped: 1 } });
    expect(actions.deliver).toHaveBeenCalledOnce();
    expect(x.alert).toHaveBeenCalledWith('billing.tick.action_required');
  });
  it('a slow delivery cannot start reconciliation after the deadline', async () => {
    const x = fixture();
    let now = 0;
    actions.deliver.mockImplementationOnce(async () => {
      now = 46000;
      return { sent: 1, failed: 0, skipped: 0 };
    });
    const report = await runScopedTick(x.rt, env, { query: x.query }, () => now);
    expect(report.errors.length).toBeGreaterThan(0);
    expect(actions.run).not.toHaveBeenCalled();
  });
  it('cancels a mail call on dispatcher loss and does not start another effect', async () => {
    const x = fixture();
    const session = new AbortController();
    const transport = vi.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(Error('aborted')), { once: true });
          session.abort();
        }),
    );
    vi.stubGlobal('fetch', transport);
    try {
      actions.deliver.mockImplementationOnce(async (_db, options) => {
        await options!.beforeSend!();
        await options!.fetch!('https://example.invalid', { method: 'POST', headers: {}, body: '{}' });
        return { sent: 1, failed: 0, skipped: 0 };
      });
      const report = await runScopedTick(x.rt, env, { query: x.query, signal: session.signal });
      expect(transport).toHaveBeenCalledOnce();
      expect(report.errors.length).toBeGreaterThan(0);
      expect(actions.run).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('a stale lease cannot start another step', async () => {
    const x = fixture();
    actions.deliver.mockImplementationOnce(async () => {
      x.state.valid = false;
      return { sent: 1, failed: 0, skipped: 0 };
    });
    await x.tick();
    expect(actions.run).not.toHaveBeenCalled();
  });
  it('rechecks binding and never takes scope from metadata alone', async () => {
    const x = fixture();
    x.state.event.orgId = ids[1]!;
    expect((await x.event()).status).toBe(503);
    x.state.event.orgId = null;
    x.state.mapping = ids[1]!;
    expect((await x.event()).status).toBe(503);
    expect(x.state.held).toBe(2);
    expect(actions.apply).not.toHaveBeenCalled();
  });
  it('uses the bound workspace when processing signed bytes', async () => {
    const x = fixture();
    actions.apply.mockImplementationOnce(async () => {
      expect(requestOrg()).toBe(ids[0]);
      return { status: 200, result: 'processed' };
    });
    expect((await x.event()).status).toBe(200);
    expect(requestOrg()).toBeUndefined();
  });
  it('preserves exact ignored or terminal replay outcomes', async () => {
    const x = fixture();
    for (const result of ['duplicate', 'ignored']) {
      x.state.inspect = result;
      expect(await (await x.event()).json()).toEqual({ ok: true, result });
    }
    expect(actions.apply).not.toHaveBeenCalled();
  });
  it('accepts authenticated redelivery after losing a committed receipt without repeating the effect', async () => {
    const x = fixture();
    x.state.failReceipt = true;
    expect((await x.event()).status).toBe(503);
    x.state.failReceipt = false;
    x.state.inspect = 'duplicate';
    expect(await (await x.event()).json()).toEqual({ ok: true, result: 'duplicate' });
    expect(x.verify).toHaveBeenCalledTimes(2);
    expect(actions.apply).toHaveBeenCalledOnce();
  });
  it('recovers an expired checkout via provider lookup and stored binding', async () => {
    const x = fixture();
    x.state.inspect = 'recover';
    Object.assign(x.state.event, {
      type: 'checkout.session.expired',
      orgId: ids[0],
      checkoutSessionId: 'cs_A',
      customerId: null,
    });
    expect((await x.event()).status).toBe(200);
    expect(x.checkout).toHaveBeenCalledWith('cs_A');
    expect(actions.apply).toHaveBeenCalledWith(x.rt, x.state.event, {
      boundOrgId: ids[0],
      signal: expect.any(AbortSignal),
      recoveredCustomerId: 'cus_A',
    });
  });
  it('retrieves deferred event by its recorded ID after late binding', async () => {
    const x = fixture();
    x.state.inspect = 'retry';
    expect((await x.event()).status).toBe(503);
    x.state.pending = 'evt_A';
    x.state.inspect = 'bound:' + ids[0];
    await x.tick();
    expect(x.retrieve).toHaveBeenCalledWith('evt_A');
    expect(actions.apply).toHaveBeenCalledOnce();
  });
  it('alerts and requires authenticated redelivery when the deferred queue is full', async () => {
    const x = fixture();
    x.state.saturated = true;
    x.state.inspect = 'retry';
    expect((await x.event()).status).toBe(503);
    expect(x.alert).toHaveBeenCalledWith('billing.event.quarantined');
    expect(actions.apply).not.toHaveBeenCalled();
    x.state.inspect = 'bound:' + ids[0];
    expect((await x.event('wrong')).status).toBe(400);
    expect((await x.event()).status).toBe(200);
    expect(actions.apply).toHaveBeenCalledOnce();
  });
  it('alerts on irreconcilable event identity and exhausted retries', async () => {
    const x = fixture();
    x.state.pending = 'evt_wrong';
    x.state.alerts = 1;
    expect(await (await x.tick()).json()).toMatchObject({ ok: false, outstanding: 1 });
    expect(x.alert).toHaveBeenCalledWith('billing.event.retry_failed');
    expect(actions.apply).not.toHaveBeenCalled();
  });
});

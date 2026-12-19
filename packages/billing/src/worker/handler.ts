import { createHash, timingSafeEqual } from 'node:crypto';
import { runForOrg } from '@kitstak/db/request-pool';
import type { GatewayEvent } from '../gateway/types';
import type { BillingRuntime } from '../server/db';
import { applyVerifiedEvent } from '../server/webhook';
import { runScopedTick, type Dispatch } from './dispatch';
import { withProviderDeadline } from './session';

export const maxBody = 1024 * 1024;
type Reply = { status: number; result: string };
const unavailable = { status: 503, result: 'unresolved' };
const digest = (input: string) => createHash('sha256').update(input).digest();
export type UseSession = <T>(tick: boolean, run: (session: Dispatch) => Promise<T>) => Promise<T>;
type Dependencies = {
  rt: BillingRuntime;
  env: NodeJS.ProcessEnv;
  useSession: UseSession;
  alert: (message: string) => void;
};

async function eventWork(
  db: Dispatch,
  action: 'next' | 'hold' | 'done' | 'alerts' | 'attempt' | 'verified',
  event?: GatewayEvent,
) {
  const { rows } = await db.query('select kitstak_billing_worker.event_work($1,$2::jsonb) as result', [
    action,
    JSON.stringify(event?.payload ?? null),
  ]);
  return rows[0]?.result;
}

async function routeEvent(db: Dispatch, rt: BillingRuntime, event: GatewayEvent): Promise<Reply> {
  if (
    (rt.mode !== 'stripe_test' && rt.mode !== 'live') ||
    event.platformMode !== rt.mode ||
    !rt.gateway ||
    rt.gateway.kind !== 'stripe'
  )
    return unavailable;
  const inspection = await db.query('select kitstak_billing_worker.ignore_unbound($1::jsonb) as result', [
    JSON.stringify(event.payload),
  ]);
  const result = inspection.rows[0]?.result;
  if (result === 'ignored' || result === 'duplicate') return { status: 200, result };
  let customerId = event.customerId;
  if (
    result === 'recover' &&
    event.type === 'checkout.session.expired' &&
    event.checkoutSessionId &&
    event.orgId &&
    !customerId
  ) {
    const session = await rt.gateway.getCheckoutSession(event.checkoutSessionId);
    if (
      session?.id === event.checkoutSessionId &&
      session.status === 'expired' &&
      session.orgId?.toLowerCase() === event.orgId.toLowerCase()
    )
      customerId = session.customerId;
  } else if (typeof result !== 'string' || !result.startsWith('bound:')) return unavailable;
  if (!customerId) return unavailable;
  const check = await db.query('select kitstak_billing_worker.customer_workspace($1) as id', [customerId]);
  const id = check.rows[0]?.id;
  if (
    typeof id !== 'string' ||
    (event.orgId && event.orgId.toLowerCase() !== id) ||
    (result !== 'recover' && result !== 'bound:' + id)
  )
    return unavailable;
  db.signal?.throwIfAborted();
  const outcome = await runForOrg(id, () =>
    applyVerifiedEvent(rt, event, {
      boundOrgId: id,
      ...(db.signal ? { signal: db.signal } : {}),
      ...(result === 'recover' ? { recoveredCustomerId: customerId } : {}),
    }),
  );
  return { status: outcome.status, result: outcome.result };
}

async function handleEvent(db: Dispatch, deps: Dependencies, event: GatewayEvent): Promise<Reply> {
  let outcome = unavailable;
  try {
    outcome = await routeEvent(db, deps.rt, event);
  } finally {
    const state = await eventWork(db, outcome.status === 200 ? 'done' : 'hold', event);
    if (outcome.status !== 200)
      deps.alert(state === 'quarantine' ? 'billing.event.quarantined' : 'billing.event.deferred');
  }
  return outcome;
}

function reply(status: number, body: object) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
export function createWorker(deps: Dependencies) {
  const { rt, env, useSession, alert } = deps;
  const secret = env.BILLING_WORKER_CRON_SECRET?.trim();
  if (!secret || secret.length < 32) throw Error('Dedicated scheduler bearer required');
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    try {
      if (path === '/api/billing/jobs/tick' && (request.method === 'POST' || request.method === 'GET')) {
        const token = /^Bearer\s+([^\s]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
        if (!timingSafeEqual(digest(token), digest(secret))) return reply(401, { ok: false });
        return await useSession(true, async (db) => {
          // Commit invalidation separately so a later failure cannot restore the last success.
          if ((await eventWork(db, 'attempt')) !== 'attempt') throw Error('Tick invalidation failed');
          const report = await withProviderDeadline(db, 45_000, (turn) => runScopedTick(rt, env, turn));
          const start = Date.now();
          let deferred = 0;
          await withProviderDeadline(db, 10_000, async (turn) => {
            if (rt.gateway?.retrieveEvent) {
              // The provider lookup authenticates the event. The database compares
              // it with the fingerprint saved from the verified delivery.
              for (let i = 0; i < 4 && Date.now() - start < 10_000; i++) {
                turn.signal?.throwIfAborted();
                const id = await eventWork(turn, 'next');
                if (typeof id !== 'string') break;
                try {
                  const event = await rt.gateway.retrieveEvent(id);
                  if (event.id !== id || event.platformMode !== rt.mode)
                    throw new Error('Event identity changed');
                  if ((await handleEvent(turn, deps, event)).status !== 200) deferred++;
                } catch {
                  deferred++;
                  alert('billing.event.retry_failed');
                }
              }
            }
          });
          const outstanding = Number(await eventWork(db, 'alerts'));
          const ok = !deferred && !report.errors.length && outstanding === 0;
          if (!ok) alert('billing.tick.action_required');
          else if ((await eventWork(db, 'verified')) !== 'verified') throw Error('Tick verification failed');
          return reply(200, { ok, ...report, deferred, outstanding });
        });
      }
      if (path === '/api/billing/webhooks/stripe' && request.method === 'POST') {
        if (!rt.gateway || rt.gateway.kind !== 'stripe' || (rt.mode !== 'live' && rt.mode !== 'stripe_test'))
          return reply(503, { ok: false });
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength > maxBody) return reply(413, { ok: false });
        let event: GatewayEvent;
        try {
          const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
          event = rt.gateway.verifyWebhook(raw, request.headers.get('stripe-signature'));
        } catch {
          return reply(400, { ok: false, result: 'bad_signature' });
        }
        if (event.platformMode !== rt.mode) return reply(503, { ok: false, result: 'unresolved' });
        const outcome = await useSession(false, (db) =>
          withProviderDeadline(db, 45_000, (turn) => handleEvent(turn, deps, event)),
        );
        return reply(outcome.status, { ok: outcome.status === 200, result: outcome.result });
      }
      return reply(404, { ok: false });
    } catch {
      alert('billing.worker.unavailable');
      return reply(503, { ok: false, result: 'unavailable' });
    }
  };
}

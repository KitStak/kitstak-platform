import type pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Dispatch } from './dispatch';
import { mailHeld, resendReady } from '@kitstak/mail';
import type { UseSession } from './handler';

const providerTurn = new AsyncLocalStorage<Dispatch>();

/** Bind every SDK subrequest, including later pages, to this request's deadline and connection. */
export function withProviderDeadline<T>(session: Dispatch, ms: number, work: (turn: Dispatch) => Promise<T>) {
  const timeout = AbortSignal.timeout(ms);
  const signal = session.signal ? AbortSignal.any([session.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const turn = { ...session, signal };
  return providerTurn.run(turn, () => work(turn));
}

export const stripeWorkerFetch: typeof fetch = async (url, init) => {
  const turn = providerTurn.getStore();
  if (!turn?.signal || !turn.verify) throw Error('Missing billing session');
  turn.signal.throwIfAborted();
  await turn.verify();
  const signals = [turn.signal, AbortSignal.timeout(8_000)];
  if (init?.signal) signals.push(init.signal);
  const signal = AbortSignal.any(signals);
  signal.throwIfAborted();
  return fetch(url, { ...init, signal, redirect: 'error' });
};

export function workerConfig(env: NodeJS.ProcessEnv) {
  if (env.BILLING_CONSUMER !== 'worker') throw Error('Worker cutover required');
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase();
  if (
    env.NODE_ENV !== 'production' ||
    (provider && provider !== 'resend') ||
    (!mailHeld(env) && !resendReady(env))
  )
    throw Error('Billing worker requires production Resend settings');
  const dispatch = env.BILLING_DISPATCH_DATABASE_URL;
  const scoped = env.BILLING_SCOPED_DATABASE_URL;
  if (!dispatch || !scoped || !env.BILLING_DATABASE_CA_FILE || !env.BILLING_PORTAL_ORIGIN)
    throw Error('Incomplete worker configuration');
  const origin = new URL(env.BILLING_PORTAL_ORIGIN);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw Error('Invalid Portal origin');
  const a = new URL(dispatch),
    b = new URL(scoped);
  for (const url of [a, b]) {
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.port !== '5432' ||
      !url.password ||
      !url.hostname ||
      url.search ||
      url.hash ||
      !/^\/[a-zA-Z0-9_]+$/.test(url.pathname)
    )
      throw Error('Direct or session-mode PostgreSQL required');
  }
  if (
    !/^kitstak_billing_dispatch(?:\.[a-z0-9]+)?$/.test(a.username) ||
    b.username !== a.username.replace('kitstak_billing_dispatch', 'kitstak_portal') ||
    a.host !== b.host ||
    a.pathname !== b.pathname
  )
    throw Error('Expected dispatch-only and scoped Portal sessions on the same target');
  const port = Number(env.PORT ?? '8432');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid worker port');
  return { dispatch, scoped, port, ca: env.BILLING_DATABASE_CA_FILE, portalUrl: origin.origin };
}

// Losing a checked-out client releases advisory locks independently of our provider requests.
// Keep its error listener installed until disposal and make loss terminal for the whole request.
export function workerSessions(pool: pg.Pool, stopping?: AbortSignal): UseSession {
  return async (tick, run) => {
    stopping?.throwIfAborted();
    const client = await pool.connect();
    const lost = new AbortController();
    const signal = stopping ? AbortSignal.any([stopping, lost.signal]) : lost.signal;
    const disconnect = () => lost.abort(Error('Billing dispatcher disconnected'));
    client.on('error', disconnect);
    client.on('end', disconnect);
    try {
      signal.throwIfAborted();
      const { rows } = await client.query(
        `select pg_backend_pid() as pid,session_user='kitstak_billing_dispatch' and current_user=session_user
        and pg_try_advisory_lock_shared(hashtextextended('kitstak-billing-drain',0))
        and (not $1::boolean or pg_try_advisory_lock(hashtextextended('kitstak-billing-tick',0))) as ready`,
        [tick],
      );
      const pid: unknown = rows[0]?.pid;
      if (rows[0]?.ready !== true || typeof pid !== 'number')
        throw Error('Worker stopped or already running');
      const verify = async () => {
        signal.throwIfAborted();
        try {
          const status = await client.query(
            `select pg_backend_pid()=$1::int
            and session_user='kitstak_billing_dispatch' and current_user=session_user
            and not exists (
             select from (values ('kitstak-billing-drain','ShareLock',true),
               ('kitstak-billing-tick','ExclusiveLock',$2::boolean)) required(label,kind,needed)
             where needed and not exists (
               select from pg_catalog.pg_locks l where l.pid=pg_backend_pid() and l.granted
               and l.locktype='advisory' and l.mode=required.kind and l.objsubid=1
               and l.classid::bigint=((hashtextextended(required.label,0)>>32)&4294967295)
               and l.objid::bigint=(hashtextextended(required.label,0)&4294967295)
             )) as ready`,
            [pid, tick],
          );
          if (status.rows[0]?.ready !== true) disconnect();
        } catch {
          disconnect();
        }
        signal.throwIfAborted();
      };
      await verify();
      await client.query("select kitstak_billing_worker.event_work('ready','null')");
      const result = await run({
        signal,
        verify,
        query: async (sql, values) => {
          await verify();
          const response = await client.query(sql, values);
          signal.throwIfAborted();
          return response;
        },
      });
      await verify();
      return result;
    } finally {
      try {
        if (!lost.signal.aborted) await client.query('select pg_advisory_unlock_all()');
      } finally {
        client.release(true);
        client.off('error', disconnect);
        client.off('end', disconnect);
      }
    }
  };
}

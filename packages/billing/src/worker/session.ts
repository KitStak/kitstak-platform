import type pg from 'pg';
import { resendReady } from '@kitstak/mail';
import type { UseSession } from './handler';

export function workerConfig(env: NodeJS.ProcessEnv) {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase();
  if (env.NODE_ENV !== 'production' || (provider && provider !== 'resend') || !resendReady(env))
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

// Locks belong to the physical session for the entire in-flight request, even
// after a lease deadline. Discard that connection rather than returning locks.
export function workerSessions(pool: pg.Pool): UseSession {
  return async (tick, run) => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        `select session_user='kitstak_billing_dispatch' and current_user=session_user
        and pg_try_advisory_lock_shared(hashtextextended('kitstak-billing-drain',0))
        and (not $1::boolean or pg_try_advisory_lock(hashtextextended('kitstak-billing-tick',0))) as ready`,
        [tick],
      );
      if (rows[0]?.ready !== true) throw Error('Worker stopped or already running');
      return await run({ query: (sql, values) => client.query(sql, values) });
    } finally {
      try {
        await client.query('select pg_advisory_unlock_all()');
      } finally {
        client.release(true);
      }
    }
  };
}

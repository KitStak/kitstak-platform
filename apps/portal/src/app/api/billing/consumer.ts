import { restrictedLogin } from '@kitstak/db/request-pool';
import { env } from '@/server/env';

/** Only existing legacy installations may consume locally. Never acquire a second identity. */
export async function legacyConsumer(run: () => Promise<Response>, denied: () => Response) {
  if (restrictedLogin(env.DATABASE_URL)) return denied();
  const consumer = process.env.BILLING_CONSUMER;
  if (!consumer && env.NODE_ENV !== 'production') return run();
  if (consumer !== 'legacy') return denied();
  const { getPool } = await import('@/server/db');
  const client = await getPool().connect();
  try {
    await client.query('BEGIN READ ONLY');
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock_shared(hashtextextended('kitstak-billing-drain',0)) AS ok",
    );
    if (!lock.rows[0]?.ok) return denied();
    const marker = await client.query(
      "SELECT consumer='legacy' AS ok FROM kitstak_billing_worker.progress WHERE singleton",
    );
    if (!marker.rows[0]?.ok) return denied();
    return await run();
  } catch {
    return denied();
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release(true);
  }
}

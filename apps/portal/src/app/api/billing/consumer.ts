import { createPgPool } from '@kitstak/db/client-pg';
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { restrictedLogin } from '@kitstak/db/request-pool';
import { env } from '@/server/env';

// Dedicated lock capacity, same legacy identity. The callback must retain the entire application pool.
let locks: ReturnType<typeof createPgPool> | undefined;

export function legacyAllowed() {
  return (
    !restrictedLogin(env.DATABASE_URL) &&
    (process.env.BILLING_CONSUMER === 'legacy' ||
      (!process.env.BILLING_CONSUMER && env.NODE_ENV !== 'production'))
  );
}

export async function legacyConsumer(run: () => Promise<Response>, denied: () => Response) {
  if (!legacyAllowed()) return denied();
  if (!process.env.BILLING_CONSUMER) return run();
  let client: import('pg').PoolClient | undefined;
  try {
    assertPreviewPool(process.env, env.DATABASE_URL, 'portal');
    locks ??= createPgPool(env.DATABASE_URL, { max: 1, applicationName: 'kitstak-portal-billing-drain' });
    client = await locks.connect();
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
    await client?.query('ROLLBACK').catch(() => undefined);
    client?.release(true);
  }
}

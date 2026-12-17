import { sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { restrictedWarehouse } from '@/server/db/restricted';
import { dbRun } from '@/server/db/sql';

/**
 * Only for shared Better Auth identity statements, after the caller checks the
 * warehouse user or authenticated self. Never include warehouse or membership
 * queries here. An existing warehouse transaction opens a savepoint, so the
 * role is restored even on a failed statement and writes commit atomically.
 */
export async function identityStatement<T>(db: AppDb, run: (identity: AppDb) => Promise<T>): Promise<T> {
  if (!restrictedWarehouse()) return run(db);
  return db.transaction(async (tx) => {
    await dbRun(tx, sql`SET LOCAL ROLE kitstak_auth`);
    const result = await run(tx);
    await dbRun(tx, sql`SET LOCAL ROLE NONE`);
    return result;
  });
}

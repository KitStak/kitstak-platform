import { sql, type SQL } from 'drizzle-orm';

interface RunsSql {
  execute(query: SQL): PromiseLike<{ rows: unknown[] }>;
}

/**
 * Runs `work` as the login role inside a transaction of an app's plain role, then goes back to the plain
 * role. Only for the log line of an agent write, which lives in `core` and must commit with the write.
 * Without the plain role (guard off) it only runs `work`. With a login that owns nothing (the two login
 * setup) `work` is refused by the database, so the write fails instead of going unlogged.
 */
export async function asLoginRole<T>(tx: RunsSql, plainRole: string, work: () => Promise<T>): Promise<T> {
  if (!/^[a-z_]+$/.test(plainRole)) throw new Error('That is not a plain role name');
  const { rows } = await tx.execute(sql`select current_user::text as name`);
  if ((rows[0] as { name?: string } | undefined)?.name !== plainRole) return work();
  // Whatever the write left for the end is checked as the plain role, before stepping out.
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`SET LOCAL ROLE NONE`);
  const done = await work();
  await tx.execute(sql.raw(`SET LOCAL ROLE "${plainRole}"`));
  return done;
}

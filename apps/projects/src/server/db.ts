/**
 * Database client: Drizzle over node-postgres with the shared `@kitstak/db` schema (core auth,
 * customers, entitlements) merged with this app's `pm` schema. Single pool per process, reused
 * across dev hot reloads via a global slot (portal/CRM pattern).
 */
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { previewConnection } from '@kitstak/db/preview-tls';
import { scopePool } from '@kitstak/db/request-pool';
import { currentOrg } from '@/server/request-org';
import type pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as coreSchema from '@kitstak/db/schema';
import { createPgPool } from '@kitstak/db/client-pg';
import * as pmSchema from '@/server/db/schema';
import { sql } from 'drizzle-orm';
import { programClockOverride } from '@/server/db/program-clock';
import { currentUnitOfWork, nestedTransaction } from '@/server/db/unit-of-work';
import { env } from '@/server/env';

export const schema = { ...coreSchema, ...pmSchema };
export type AppSchema = typeof schema;
export type Database = NodePgDatabase<AppSchema>;
/** A transaction handle. Domain functions accept `Executor` to run inside or outside a tx. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Executor = Database | Transaction;

interface DbGlobal {
  __kitstakProjectsRawPool?: pg.Pool;
}

// Only the physical pool survives HMR. Keep React's per-render cache in its own bundle.
let scopedPool: pg.Pool | undefined;
let database: Database | undefined;
const globalSlot = globalThis as typeof globalThis & DbGlobal;

export function getPool(): pg.Pool {
  assertPreviewPool(process.env, env.DATABASE_URL, 'projects');
  const transport = previewConnection(process.env, env.DATABASE_URL, 'projects');
  globalSlot.__kitstakProjectsRawPool ??= createPgPool(transport.connectionString, {
    ...(transport.ssl ? { trustedCa: transport.ssl.ca } : {}),
    max: env.DB_POOL_MAX,
    applicationName: 'kitstak-projects',
  });
  scopedPool ??= scopePool(globalSlot.__kitstakProjectsRawPool, env.DATABASE_URL, currentOrg);
  return scopedPool;
}

export function getDb(): Database {
  database ??= drizzle(getPool(), { schema });
  return database;
}

/**
 * Lazily-initialised shared database handle. Inside a unit of work (an agent write, see
 * `db/unit-of-work.ts`) it is that write's transaction; everywhere else it is the pool.
 */
export const db: Database = new Proxy({} as Database, {
  get(_target, property, receiver) {
    const unit = currentUnitOfWork();
    if (property === 'transaction')
      return clockedTransaction(unit ? nestedTransaction(unit) : getDb().transaction.bind(getDb()));
    const instance = unit ? unit.executor : getDb();
    const value: unknown = Reflect.get(instance, property, receiver);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

/**
 * With the program clock overridden (tests, the seed), each transaction first stamps that time as
 * `pm.now` so the build finish triggers date a finish on the program's day, not the server's.
 * Without an override this is the plain transaction.
 */
function clockedTransaction(run: Database['transaction']): Database['transaction'] {
  return ((fn, config) =>
    run(async (tx) => {
      const at = programClockOverride();
      if (at) await tx.execute(sql`select set_config('pm.now', ${at.toISOString()}, true)`);
      return fn(tx);
    }, config)) as Database['transaction'];
}

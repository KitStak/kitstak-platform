/**
 * Database client (Drizzle over node-postgres). Single pool per process; reused across
 * Next.js dev hot reloads via a global slot.
 */
import { scopePool } from '@kitstak/db/request-pool';
import { previewConnection } from '@kitstak/db/preview-tls';
import { currentOrg } from '@/server/request-org';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { env } from '@/server/env';
import * as schema from './schema';

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
/** A transaction handle; services accept `Executor` so they can run inside or outside a tx. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Executor = Database | Transaction;

interface DbGlobal {
  __kitstakCrmRawPool?: pg.Pool;
}

// Only the physical pool survives HMR. Keep React's per-render cache in its own bundle.
let scopedPool: pg.Pool | undefined;
let database: Database | undefined;
const globalSlot = globalThis as typeof globalThis & DbGlobal;

function createPool(): pg.Pool {
  assertPreviewPool(process.env, env.DATABASE_URL, 'crm');
  const pool = new pg.Pool({
    ...previewConnection(process.env, env.DATABASE_URL, 'crm'),
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Serverless self-healing: a connection poisoned by a suspended instance (query frozen
    // in flight when the response ended) must recycle within minutes, not wedge the pool.
    maxLifetimeSeconds: 300,
    // Server-side kill switch: pg sends statement_timeout (ms) in the startup packet, so the
    // backend cancels statements running past 30 s even while the client is frozen. Supavisor
    // transaction mode may ignore it — defense in depth, never correctness.
    statement_timeout: 30_000,
    application_name: 'kitstak-crm',
  });
  pool.on('error', (error) => {
    // Idle client errors (e.g. server restart) must not crash the process.
    process.stderr.write(`[db] idle client error: ${error.message}\n`);
  });
  return pool;
}

export function getPool(): pg.Pool {
  globalSlot.__kitstakCrmRawPool ??= createPool();
  scopedPool ??= scopePool(globalSlot.__kitstakCrmRawPool, env.DATABASE_URL, currentOrg);
  return scopedPool;
}

export function getDb(): Database {
  database ??= drizzle(getPool(), { schema, casing: 'snake_case' });
  return database;
}

/** Lazily-initialised shared database handle. */
export const db: Database = new Proxy({} as Database, {
  get(_target, property, receiver) {
    const instance = getDb();
    const value: unknown = Reflect.get(instance, property, receiver);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

/** Round-trip check used by the health endpoint. */
export async function pingDatabase(): Promise<
  { ok: true; latencyMs: number } | { ok: false; error: string }
> {
  const started = performance.now();
  try {
    await getPool().query('select 1');
    return { ok: true, latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Unknown database error' };
  }
}

export { schema };

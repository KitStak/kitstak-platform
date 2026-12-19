/**
 * Database client (Drizzle over node-postgres via @kitstak/db factories). Single pool per
 * process, reused across Next.js dev hot reloads via a global slot (CRM pattern).
 */
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { previewConnection } from '@kitstak/db/preview-tls';
import { scopePool } from '@kitstak/db/request-pool';
import { portalOrg } from '@/server/tenant';
import type pg from 'pg';
import { createPgDb, createPgPool, type KitstakPgDatabase } from '@kitstak/db/client-pg';
import { env } from '@/server/env';

export type Database = KitstakPgDatabase;

interface DbGlobal {
  __kitstakPortalRaw?: pg.Pool;
}

// The underlying pool survives hot reloads. Scope callbacks must belong to this bundle.
let localDb: Database | undefined;
let scoped: pg.Pool | undefined;
const globalSlot = globalThis as typeof globalThis & DbGlobal;

export function getPool(): pg.Pool {
  assertPreviewPool(process.env, env.DATABASE_URL, 'portal');
  const transport = previewConnection(process.env, env.DATABASE_URL, 'portal');
  globalSlot.__kitstakPortalRaw ??= createPgPool(transport.connectionString, {
    ...(transport.ssl ? { trustedCa: transport.ssl.ca } : {}),
    max: env.DB_POOL_MAX,
    applicationName: 'kitstak-portal',
  });
  scoped ??= scopePool(globalSlot.__kitstakPortalRaw, env.DATABASE_URL, portalOrg);
  return scoped;
}

export function getDb(): Database {
  localDb ??= createPgDb(getPool());
  return localDb;
}

/** Lazily-initialised shared database handle. */
export const db: Database = new Proxy({} as Database, {
  get(_target, property, receiver) {
    const instance = getDb();
    const value: unknown = Reflect.get(instance, property, receiver);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

/** Delivery claims and status writes must share a key even across transaction-pool leases.
 * The key is random and contains neither the address nor the code. */
export function authMailDb(key: string): Database {
  getPool();
  return createPgDb(
    scopePool(globalSlot.__kitstakPortalRaw!, env.DATABASE_URL, () => undefined, undefined, key),
  );
}

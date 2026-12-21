/**
 * The search's own small database pool, and the time limit every search statement runs under.
 *
 * Search runs on each pause in typing and reads tables that grow without bound, so it is kept away
 * from the pool the rest of the Portal lives on: at most `SEARCH_POOL_MAX` connections, and a
 * statement the database has worked on for `SEARCH_STATEMENT_TIMEOUT_MS` is cancelled there. A slow
 * search then costs the person one app's rows for one keystroke, never a sign in or a page load.
 */
import 'server-only';
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { previewConnection } from '@kitstak/db/preview-tls';
import { scopePool } from '@kitstak/db/request-pool';
import { portalOrg } from '@/server/tenant';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import {
  createPgDb,
  createPgPool,
  type KitstakPgDatabase,
  type KitstakPgTransaction,
} from '@kitstak/db/client-pg';
import { env } from '@/server/env';
import type { SearchSource } from './context';

/**
 * One connection for each app a search can read (crm, wms, projects, pulse, crew, ledger), so all of
 * them run at the same time. With fewer, the apps wait in line for a connection, and on production
 * every statement is a round trip to a database in another region: 3 connections made each search
 * take about 2 seconds.
 */
export const SEARCH_POOL_MAX = 6;
export const SEARCH_STATEMENT_TIMEOUT_MS = 2_000;

interface SearchDbGlobal {
  __kitstakPortalSearchRaw?: pg.Pool;
}

// One pool per process, kept across dev hot reloads (the pattern of src/server/db.ts).
// The underlying pool survives hot reloads. Scope callbacks must belong to this bundle.
let localDb: KitstakPgDatabase | undefined;
let scoped: pg.Pool | undefined;
const globalSlot = globalThis as typeof globalThis & SearchDbGlobal;

export function getSearchDb(): KitstakPgDatabase {
  assertPreviewPool(process.env, env.DATABASE_URL, 'portal');
  const transport = previewConnection(process.env, env.DATABASE_URL, 'portal');
  globalSlot.__kitstakPortalSearchRaw ??= createPgPool(transport.connectionString, {
    ...(transport.ssl ? { trustedCa: transport.ssl.ca } : {}),
    max: SEARCH_POOL_MAX,
    statementTimeoutMs: SEARCH_STATEMENT_TIMEOUT_MS,
    applicationName: 'kitstak-portal-search',
  });
  scoped ??= scopePool(globalSlot.__kitstakPortalSearchRaw, env.DATABASE_URL, portalOrg);
  localDb ??= createPgDb(scoped);
  return localDb;
}

/**
 * A connection runs one statement at a time, and an app starts several together (`Promise.all`).
 * The driver used to queue them itself and warns that it will stop. This queues them here: each
 * `execute` waits for the one before it, whether that one worked or failed.
 */
function oneAtATime(tx: KitstakPgTransaction): KitstakPgTransaction {
  let last: Promise<unknown> = Promise.resolve();
  const execute = (...args: Parameters<KitstakPgTransaction['execute']>): Promise<unknown> => {
    const run = last.then(() => tx.execute(...args));
    last = run.catch(() => undefined);
    return run;
  };
  return new Proxy(tx, {
    get(target, prop) {
      if (prop === 'execute') return execute;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Runs one app's search on one connection, inside a transaction that sets the time limit itself.
 * The pool also asks for the limit when it connects, but a pooler in transaction mode (Supabase)
 * may drop that, and `SET LOCAL` inside the transaction is the form it always honours. The
 * transaction only reads, and its statements run one after another. One connection per app also caps a search at `SEARCH_POOL_MAX` statements
 * at a time, however many it has to run.
 */
export function timeLimited(db: KitstakPgDatabase, source: SearchSource): SearchSource {
  return (ctx) => limitedRead(db, (tx) => source({ ...ctx, db: tx }));
}

/**
 * Runs `read` on one connection in a transaction that only reads and cancels a statement after
 * `SEARCH_STATEMENT_TIMEOUT_MS`. The search uses it for each app, the question box for each answer.
 */
export function limitedRead<T>(
  db: KitstakPgDatabase,
  read: (tx: KitstakPgTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      // A constant, not a typed value: SET takes no bound parameters.
      await tx.execute(sql.raw(`set local statement_timeout = ${SEARCH_STATEMENT_TIMEOUT_MS}`));
      return read(oneAtATime(tx));
    },
    { accessMode: 'read only' },
  );
}

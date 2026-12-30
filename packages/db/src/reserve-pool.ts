/**
 * A pool that cannot wait for itself.
 *
 * Work inside a transaction often reads something on a second connection: settings, access, or a
 * sibling app's tables, which the plain role of the transaction may not read. When every connection
 * of the pool is held by such a transaction, each one waits for a connection that only the others
 * can give back, until all of them time out (F-250).
 *
 * So a connection asked for inside a transaction comes from a small reserve, and one asked for
 * inside a transaction of that reserve comes from the next. Whoever holds a connection only ever
 * waits for the level below, which can always finish. A reserve is made on first use.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';

// Multiple Next.js bundles share the pool, so they share the storage handle too (as in `request-pool`).
const slot = globalThis as typeof globalThis & { __kitstakTransactionDepth?: AsyncLocalStorage<number> };
const depths = (slot.__kitstakTransactionDepth ??= new AsyncLocalStorage<number>());

/** How many transactions this call chain is inside of. A savepoint is not one of its own. */
export function transactionDepth(): number {
  return depths.getStore() ?? 0;
}

/** Runs the callback of a transaction one level deeper. */
export function insideTransaction<T>(work: () => T): T {
  return depths.run(transactionDepth() + 1, work);
}

/** Counts the transactions of a Drizzle handle, so reads inside them use the reserve. Changes the handle and returns it. */
export function countTransactions<Db extends object>(handle: Db): Db {
  const counted = handle as {
    transaction?: (work: (tx: unknown) => unknown, ...config: unknown[]) => unknown;
  };
  const transaction = counted.transaction?.bind(handle);
  if (transaction)
    counted.transaction = (work, ...config) =>
      transaction((tx) => insideTransaction(() => work(tx)), ...config);
  return handle;
}

/** `make(max)` opens a pool on one login. The returned pool hands out its own connections, or those of a reserve. */
export function poolWithReserve(max: number, make: (max: number) => pg.Pool): pg.Pool {
  const pool = make(max);
  const reserves: pg.Pool[] = [];
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const end = pool.end.bind(pool) as () => Promise<void>;
  // `pool.query` asks `this.connect` too, so both kinds of statement pass here.
  pool.connect = ((...args: unknown[]) => {
    const depth = transactionDepth();
    if (depth === 0) return connect(...args);
    const reserve = (reserves[depth - 1] ??= make(Math.ceil(max / 2)));
    return (reserve.connect as (...args: unknown[]) => unknown)(...args);
  }) as pg.Pool['connect'];
  pool.end = (async () => {
    await Promise.all([
      end(),
      ...reserves
        .splice(0)
        .filter(Boolean)
        .map((reserve) => reserve.end()),
    ]);
  }) as pg.Pool['end'];
  return pool;
}

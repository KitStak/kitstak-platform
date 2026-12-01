/**
 * A unit of work: one transaction that everything in its async scope uses through the shared `db`
 * handle, so a whole write (domain calls, activity, notifications, automations) commits or rolls back
 * together. The agent endpoint uses it for dry runs, and to commit a write with its log line. The
 * screens do not use it.
 *
 *  - `db.transaction(...)` inside becomes a savepoint. Two at once on one connection would mix their
 *    savepoints, so they run one after the other. Inside its callback, `db` is the savepoint too.
 *  - Work that outlives the unit (Next `after()` callbacks, detached promises) finds it closed and
 *    uses the pool again. It never touches a finished transaction.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '@/server/db';

export interface UnitOfWork {
  readonly executor: Transaction;
  readonly parent: UnitOfWork | null;
  open: boolean;
  /** Settles when the savepoint before the next one is finished. */
  tail: Promise<void>;
}

const scope = new AsyncLocalStorage<UnitOfWork>();

/** The innermost unit of this async scope that is still open, or null. */
export function currentUnitOfWork(): UnitOfWork | null {
  let unit = scope.getStore() ?? null;
  while (unit && !unit.open) unit = unit.parent;
  return unit;
}

async function runInside<T>(executor: Transaction, parent: UnitOfWork | null, work: () => Promise<T>): Promise<T> {
  const unit: UnitOfWork = { executor, parent, open: true, tail: Promise.resolve() };
  try {
    return await scope.run(unit, work);
  } finally {
    unit.open = false;
  }
}

type TransactionFn = Database['transaction'];

/** What `db.transaction` is inside a unit of work. */
export function nestedTransaction(unit: UnitOfWork): TransactionFn {
  return async (work) => {
    const before = unit.tail;
    let release: () => void = () => undefined;
    unit.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await before;
    try {
      return await unit.executor.transaction((tx) => runInside(tx, unit, () => work(tx)));
    } finally {
      release();
    }
  };
}

/** Carries a dry run's result out of the transaction that is rolled back. */
class DryRunRollback extends Error {
  constructor(readonly output: unknown) {
    super('dry run');
    this.name = 'DryRunRollback';
  }
}

export interface UnitOfWorkOptions<T> {
  readonly dryRun: boolean;
  /** Runs last, in the same transaction, before a real write commits. Throwing undoes the write. */
  readonly beforeCommit: (tx: Transaction, output: T) => Promise<void>;
}

/**
 * Runs `work` in one transaction. A dry run is always rolled back, after the checks the database
 * would make at commit, so it finds what the real write would refuse.
 */
export async function runUnitOfWork<T>(database: Database, work: () => Promise<T>, options: UnitOfWorkOptions<T>): Promise<T> {
  if (currentUnitOfWork()) throw new Error('A unit of work is already open');
  try {
    return await database.transaction(async (tx) => {
      // A function that is stopped mid write must not hold its locks and its connection.
      await tx.execute(sql`set local statement_timeout = '30s'`);
      await tx.execute(sql`set local idle_in_transaction_session_timeout = '30s'`);
      const output = await runInside(tx, null, work);
      if (options.dryRun) {
        // Also fails when a statement failed and was swallowed, as the real write would.
        await tx.execute(sql`set constraints all immediate`);
        throw new DryRunRollback(output);
      }
      await options.beforeCommit(tx, output);
      return output;
    });
  } catch (error: unknown) {
    if (error instanceof DryRunRollback) return error.output as T;
    throw error;
  }
}

/**
 * A unit of work: one transaction that everything in its async scope uses through an app's shared
 * `db` handle, so a whole write (domain calls, activity, notifications, automations) commits or rolls
 * back together. The agent endpoints use it for dry runs, and to commit a write with its log line. The
 * screens do not use it.
 *
 *  - `db.transaction(...)` inside becomes a savepoint. Two at once on one connection would mix their
 *    savepoints, so they run one after the other. Inside its callback, `db` is the savepoint too.
 *  - Work that outlives the unit (Next `after()` callbacks, detached promises) finds it closed and
 *    uses the pool again. It never touches a finished transaction.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type SQL } from 'drizzle-orm';

interface RunsSql {
  execute(query: SQL): PromiseLike<unknown>;
}

/** A Drizzle database, as far as a unit of work needs it. */
interface HasTransaction {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle's own `transaction` is generic in ways no shared type can name
  transaction: (work: (tx: any) => Promise<any>, ...rest: any[]) => Promise<any>;
}

export type TransactionOf<Db extends HasTransaction> = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface UnitOfWork<Tx> {
  readonly executor: Tx;
  readonly parent: UnitOfWork<Tx> | null;
  open: boolean;
  /** Settles when the savepoint before the next one is finished. */
  tail: Promise<void>;
}

export interface UnitOfWorkOptions<Tx, T> {
  readonly dryRun: boolean;
  /** Runs last, in the same transaction, before a real write commits. Throwing undoes the write. */
  readonly beforeCommit: (tx: Tx, output: T) => Promise<void>;
  /** A statement, or a pause between two, longer than this ends the write. Default 30. */
  readonly timeoutSeconds?: number;
}

/** Carries a dry run's result out of the transaction that is rolled back. */
class DryRunRollback extends Error {
  constructor(readonly output: unknown) {
    super('dry run');
    this.name = 'DryRunRollback';
  }
}

const DEFAULT_TIMEOUT_SECONDS = 30;

export interface UnitsOfWork<Db extends HasTransaction> {
  /** The innermost unit of this async scope that is still open, or null. */
  readonly current: () => UnitOfWork<TransactionOf<Db>> | null;
  /** What `db.transaction` is inside a unit of work. */
  readonly nestedTransaction: (unit: UnitOfWork<TransactionOf<Db>>) => Db['transaction'];
  /**
   * Runs `work` in one transaction. A dry run is always rolled back, after the checks the database
   * would make at commit, so it finds what the real write would refuse.
   */
  readonly run: <T>(
    database: Db,
    work: () => Promise<T>,
    options: UnitOfWorkOptions<TransactionOf<Db>, T>,
  ) => Promise<T>;
}

export function createUnitsOfWork<Db extends HasTransaction>(): UnitsOfWork<Db> {
  type Tx = TransactionOf<Db>;
  const scope = new AsyncLocalStorage<UnitOfWork<Tx>>();

  function current(): UnitOfWork<Tx> | null {
    let unit = scope.getStore() ?? null;
    while (unit && !unit.open) unit = unit.parent;
    return unit;
  }

  async function runInside<T>(
    executor: Tx,
    parent: UnitOfWork<Tx> | null,
    work: () => Promise<T>,
  ): Promise<T> {
    const unit: UnitOfWork<Tx> = { executor, parent, open: true, tail: Promise.resolve() };
    try {
      return await scope.run(unit, work);
    } finally {
      unit.open = false;
    }
  }

  function nestedTransaction(unit: UnitOfWork<Tx>): Db['transaction'] {
    const nested = async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
      const before = unit.tail;
      let release: () => void = () => undefined;
      unit.tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await before;
      try {
        return (await (unit.executor as HasTransaction).transaction((tx: Tx) =>
          runInside(tx, unit, () => work(tx)),
        )) as T;
      } finally {
        release();
      }
    };
    return nested as Db['transaction'];
  }

  async function run<T>(database: Db, work: () => Promise<T>, options: UnitOfWorkOptions<Tx, T>): Promise<T> {
    if (current()) throw new Error('A unit of work is already open');
    const seconds = options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    if (!Number.isInteger(seconds) || seconds < 1)
      throw new Error('A unit of work needs a whole number of seconds');
    try {
      return (await database.transaction(async (tx: Tx) => {
        const runs = tx as RunsSql;
        // A function that is stopped mid write must not hold its locks and its connection.
        await runs.execute(sql.raw(`set local statement_timeout = '${seconds}s'`));
        await runs.execute(sql.raw(`set local idle_in_transaction_session_timeout = '${seconds}s'`));
        const output = await runInside(tx, null, work);
        if (options.dryRun) {
          // Also fails when a statement failed and was swallowed, as the real write would.
          await runs.execute(sql`set constraints all immediate`);
          throw new DryRunRollback(output);
        }
        await options.beforeCommit(tx, output);
        return output;
      })) as T;
    } catch (error: unknown) {
      if (error instanceof DryRunRollback) return error.output as T;
      throw error;
    }
  }

  return { current, nestedTransaction, run };
}

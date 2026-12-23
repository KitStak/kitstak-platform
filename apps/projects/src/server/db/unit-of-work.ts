/** This app's unit of work (`@kitstak/db/unit-of-work`): `db` in `@/server/db` joins it. */
import { createUnitsOfWork } from '@kitstak/db/unit-of-work';
import type { Database } from '@/server/db';

const units = createUnitsOfWork<Database>();

export const currentUnitOfWork = units.current;
export const nestedTransaction = units.nestedTransaction;
export const runUnitOfWork = units.run;

/**
 * Runs `work` as one transaction that every domain call inside it joins through the shared `db`:
 * a new unit of work, or a savepoint of the one already open (an agent write, an outbox delivery).
 */
export function inOneTransaction<T>(database: Database, work: () => Promise<T>): Promise<T> {
  const unit = units.current();
  return unit
    ? units.nestedTransaction(unit)(() => work())
    : units.run(database, work, { dryRun: false, beforeCommit: async () => undefined });
}

/** This app's unit of work (`@kitstak/db/unit-of-work`): `db` in `@/server/db` joins it. */
import { createUnitsOfWork, type UnitOfWork } from '@kitstak/db/unit-of-work';
import type { Database, Transaction } from '@/server/db';

const units = createUnitsOfWork<Database>();

export type AppUnitOfWork = UnitOfWork<Transaction>;
export const currentUnitOfWork = units.current;
export const nestedTransaction = units.nestedTransaction;
export const runUnitOfWork = units.run;

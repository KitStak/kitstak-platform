/**
 * The owner handle, with no guard: the second escape hatch of the database guard (docs/pulse/CONTRACTS.md section 12, rule 13),
 * for better auth only. Better auth keeps its own tables in `core` and runs before any workspace
 * is known. Nothing else may import this file (`src/server/db-guard.test.ts`).
 *
 * Also the health check of the guard: is the flag on, can this login become the plain role, and
 * is the guard in force right now?
 */
import { createDbGuardStatus, createOwnerHandle } from '@kitstak/db/db-scope';
import { drizzle } from 'drizzle-orm/node-postgres';
import { dbGuardInForce, getOwnerPool, refreshGuardRole, schema, type Database } from '@/server/db';
import { DB_GUARD_ROLE, dbGuardOn } from '@/server/db/scope';

export type { DbGuardStatus } from '@kitstak/db/db-scope';

export const systemDb: Database = createOwnerHandle<Database>('__kitstakCrewSystemDb', () =>
  drizzle(getOwnerPool(), { schema }),
);

/** The state of the guard, checked fresh. Never throws. The check the guarded pool kept says whether statements run as `crew_app` right now. */
export const dbGuardStatus = createDbGuardStatus({
  role: DB_GUARD_ROLE,
  dbGuardOn,
  refreshGuardRole: () => refreshGuardRole(),
  plainRoleWorks: () => dbGuardInForce().active,
});

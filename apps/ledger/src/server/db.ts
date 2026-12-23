/**
 * Database client: Drizzle over node-postgres with the shared `@kitstak/db` schema (core auth,
 * customers, entitlements) merged with this app's `ledger` schema. Single pool per process, reused
 * across dev hot reloads via a global slot (portal/CRM pattern).
 *
 * THE DATABASE GUARD (always on in production, `LEDGER_DB_GUARD=1` elsewhere; CONTRACTS section 12, rule 13)
 *
 * In legacy deployments the login role owns the `ledger` tables, and an owner skips row level security. With the guard
 * on, `db` never runs a statement as the owner. Every statement and every transaction opens with
 *
 *   SET LOCAL ROLE ledger_app; SELECT set_config('ledger.org_id', '<org uuid>', true)
 *
 * so the policies of `drizzle/0000_ledger_init.sql` apply and a query can only see and write
 * the rows of one workspace, whatever its WHERE clause says. The org comes from the scope in
 * `src/server/db/scope.ts` (`scoped`, `withOrg`, and the escape hatch `asSystem`). The owner
 * handle for better auth is `src/server/db/system.ts`.
 *
 * A statement with no scope at all is refused (`DbGuardError`), so a forgotten scope is an error,
 * never a query as the owner. With the guard off (never in production), `db` is the plain pool and nothing changes.
 *
 * WHEN THE PLAIN ROLE CANNOT BE USED. Before the first guarded statement, and again after a
 * refusal, the app tries what it is about to do (`checkGuardRole`: SET LOCAL ROLE ledger_app, the
 * workspace setting, a read of ledger.accounts and core.member, then ROLLBACK). If that fails, the
 * guard is not in force and every failed check writes a loud error line with the reason.
 *   In production every workspace statement is refused (`DbGuardError`): no page shows workspace data
 *   until it is fixed. Cross workspace work (`asSystem`, better auth) still runs.
 *   Outside production statements run as the login role, the same as with the flag off.
 * It checks again every 30 seconds, so a grant made by hand takes effect without a redeploy.
 * `GET /api/health` answers 503 "degraded" while this lasts.
 *
 * A restricted service login never opens an owner pool. Its unscoped bootstrap runs as kitstak_auth.
 * TWO LOGINS (legacy only, CONTRACTS section 12, rule 13). With `LEDGER_OWNER_DATABASE_URL` set,
 * guarded statements use `DATABASE_URL` (a login that owns nothing and may only become ledger_app)
 * and the owner work (`asSystem`, better auth, the guard off) uses the owner URL. Unset, both are
 * the same pool, as before.
 */
import type pg from 'pg';
import { assertPreviewPool } from '@kitstak/auth/vercel-preview';
import { createGuardedDb as createDbGuard, type GuardRoleCheck } from '@kitstak/db/guarded-db';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as coreSchema from '@kitstak/db/schema';
import * as ledgerSchema from '@/server/db/schema';
import {
  currentDbScope,
  systemOrg,
  DB_GUARD_ROLE,
  DbGuardError,
  dbGuardOn,
  dbGuardRequired,
  guardSetup,
  notePermissionDenied,
  withOrg,
} from '@/server/db/scope';
import { currentUnitOfWork, nestedTransaction } from '@/server/db/unit-of-work';
import { env } from '@/server/env';

export type { GuardRoleCheck } from '@kitstak/db/guarded-db';

export const schema = { ...coreSchema, ...ledgerSchema };
export type AppSchema = typeof schema;
export type Database = NodePgDatabase<AppSchema>;
/** A transaction handle. Domain functions accept `Executor` to run inside or outside a tx. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Executor = Database | Transaction;

/**
 * The guard itself lives in `@kitstak/db/guarded-db`. This file gives it Ledger's names. Every hook
 * is a lazy arrow, so a test that mocks part of `@/server/db/scope` or `@/server/env` still works.
 */
const guard = createDbGuard<AppSchema>({
  app: 'ledger',
  label: 'Ledger',
  globalPrefix: '__kitstakLedger',
  schema,
  guardRole: () => DB_GUARD_ROLE,
  probeTable: 'ledger.accounts',
  missingRoleHint: 'Run the Ledger migrations, or make it by hand (CONTRACTS section 12, rule 13).',
  grantsFile: 'drizzle/0000_ledger_init.sql',
  databaseUrl: () => env.DATABASE_URL,
  ownerDatabaseUrl: () => env.LEDGER_OWNER_DATABASE_URL,
  poolMax: () => env.DB_POOL_MAX,
  assertPool: () => assertPreviewPool(process.env, env.DATABASE_URL, 'ledger'),
  scope: {
    guardSetup: () => guardSetup(),
    dbGuardOn: () => dbGuardOn(),
    dbGuardRequired: () => dbGuardRequired(),
    notePermissionDenied: (error) => notePermissionDenied(error),
    systemOrg: () => systemOrg(),
    currentDbScope: () => currentDbScope(),
  },
  units: {
    current: () => currentUnitOfWork(),
    nestedTransaction: (unit) => nestedTransaction(unit),
  },
});

/**
 * Tries exactly what a guarded statement does, on one connection of `pool`, and rolls it back:
 * `BEGIN; SET LOCAL ROLE <role>; set_config('ledger.org_id', ...)`, then a read of `ledger.accounts` and
 * `core.member` and a look at the write grants. Never throws. `role` is for tests with probe roles.
 */
export const checkGuardRole: (pool: pg.Pool, role?: string) => Promise<GuardRoleCheck> = guard.checkGuardRole;

/** Runs the check now (health check, tests) and keeps the answer for the guarded statements. */
export const refreshGuardRole: (pool?: pg.Pool) => Promise<GuardRoleCheck> = guard.refreshGuardRole;

/** Is the guard in force right now? `requested`: the flag. `active`: the last check passed. */
export const dbGuardInForce: (pool?: pg.Pool) => {
  requested: boolean;
  active: boolean;
  check: GuardRoleCheck | null;
} = guard.dbGuardInForce;

/** The app's pool on `DATABASE_URL`. Guarded statements always run here. */
export const getPool: () => pg.Pool = guard.getPool;

/**
 * The pool for work that runs as the owner: `asSystem`, better auth, and (outside production)
 * everything while the guard is off or not in force. The same pool as `getPool()` unless
 * `LEDGER_OWNER_DATABASE_URL` is set (the two login setup).
 */
export const getOwnerPool: () => pg.Pool = guard.getOwnerPool;

/**
 * Narrows an owner transaction (`asSystem`) to one workspace for the rest of that transaction: the
 * same opening `GuardedPool` runs after `begin` (the plain role and the workspace setting). For work
 * that must read a sibling schema as the owner first and then change workspace rows in the same
 * transaction, so it never holds one connection while it waits for another (a WMS bill held while
 * its invoice is sent, F-119). It never widens again: `SET LOCAL ROLE` lasts until the transaction
 * ends. With the guard off (never in production), or outside production while the plain role
 * cannot be used, the transaction stays as it is, the same as `GuardedPool`.
 */
export async function narrowToWorkspace(tx: Transaction, orgId: string): Promise<void> {
  const setup = withOrg(orgId, () => guardSetup());
  if (setup === null) return;
  if (!(await guard.guardRoleUsable(getPool()))) {
    if (dbGuardRequired()) throw new DbGuardError(guard.refusal);
    return;
  }
  await tx.execute(sql.raw(`SET LOCAL ROLE "${DB_GUARD_ROLE}"`));
  await tx.execute(sql`select set_config('ledger.org_id', ${orgId.toLowerCase()}, true)`);
}

/** A guarded Drizzle handle over two pools (`getDb` uses the app's; tests pass probe logins). */
export const createGuardedDb: (appPool: pg.Pool, ownerPool?: () => pg.Pool) => Database =
  guard.createGuardedDb;

export const getDb: () => Database = guard.getDb;

/**
 * Lazily-initialised shared database handle. With the guard on, every statement needs a scope.
 * Inside an agent write it is that write's transaction; everywhere else it is the pool.
 */
export const db: Database = guard.db;

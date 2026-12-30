/**
 * The database guard of an app with its own schema and row level security (CONTRACTS section 12,
 * rule 13), in one place. It was copied into `src/server/db.ts` of Crew, Ledger and Pulse; each app
 * now binds it there with its schema, plain role, probe table, flags, words and policy.
 *
 * With the guard on, the handle never runs a workspace statement as the owner. Every statement and
 * every transaction opens with
 *
 *   SET LOCAL ROLE <app>_app; SELECT set_config('<app>.org_id', '<org uuid>', true)
 *
 * (the text comes from the app's scope, `@kitstak/db/db-scope`), so the policies apply and a query
 * can only see and write the rows of one workspace, whatever its WHERE clause says. A statement
 * with no scope at all is refused (`DbGuardError`). With the guard off (never in production) the
 * handle is the plain pool.
 *
 * WHEN THE PLAIN ROLE CANNOT BE USED. Before the first guarded statement, and again after a
 * refusal, the guard tries what it is about to do (`checkGuardRole`: SET LOCAL ROLE, the workspace
 * setting, a read of the probe table and core.member, then ROLLBACK). If that fails, the guard is
 * not in force and every failed check writes a loud error line with the reason.
 *   In production every workspace statement is refused (`DbGuardError`). Cross workspace work
 *   (`asSystem`, better auth) still runs.
 *   Outside production statements run as the login role, the same as with the flag off.
 * It checks again every 30 seconds, so a grant made by hand takes effect without a redeploy.
 *
 * TWO POLICIES (`policy`). The apps differed before they shared this file, and each keeps its own
 * until one is chosen for all (OWNER_REVIEW OR-132).
 *   `standard` (Crew, Ledger): a ready answer is kept until a statement is refused the role, an
 *   unsure check (the database did not answer) goes ahead guarded, and a failed probe ROLLBACK does
 *   not change the answer.
 *   `strict` (Pulse): the probe also checks that row security is active on every workspace table, a
 *   failed probe ROLLBACK makes the check unsure, a ready answer is checked again after 30 seconds,
 *   and production refuses workspace statements on an unsure check.
 *
 * A restricted service login never opens an owner pool. Its unscoped bootstrap runs as kitstak_auth.
 * TWO LOGINS (legacy only). With an owner URL set, guarded statements use the app URL (a login that
 * owns nothing and may only become the plain role) and the owner work uses the owner URL. Unset,
 * both are the same pool.
 *
 * A second connection asked for inside a transaction comes from a reserve, so transactions that hold
 * every connection never wait for each other (`reserve-pool.ts`).
 *
 * Every name that reaches SQL text here is a constant of the binding and is checked against a
 * plain identifier pattern: `app` and `probeTable` when the guard is made, the role on each check.
 */
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { createPgPool } from './client-pg';
import { DbGuardError } from './db-scope';
import { previewConnection } from './preview-tls';
import { restrictedLogin, scopePool } from './request-pool';
import { countTransactions, poolWithReserve, transactionDepth } from './reserve-pool';

type QueryArgs = [config: string | pg.QueryConfig, values?: unknown[]];

/** What `checkGuardRole` found. `reason` is a plain sentence when `ready` is false. */
export interface GuardRoleCheck {
  /** The login can become the plain role, the role cannot skip row level security, and it holds its grants. */
  readonly ready: boolean;
  /** True when the answer is certain. False when the database did not answer (nothing is cached then). */
  readonly definite: boolean;
  readonly reason: string | null;
  /** The role the app signs in as. */
  readonly login: string | null;
  /**
   * True when the login itself skips row level security (a superuser, BYPASSRLS, or the owner of
   * the app's tables), so SQL that runs RESET ROLE would see every workspace. False with a login
   * that owns nothing (the two login setup). Null when it could not be read.
   */
  readonly loginCanStepOut: boolean | null;
}

interface GuardRoleState {
  check: GuardRoleCheck | null;
  at: number;
  /** The check on its way, by transaction depth: a transaction never waits for a check that waits for its connection. */
  readonly pending: Map<number, Promise<GuardRoleCheck>>;
}

/** A unit of work the handle may join (`@kitstak/db/unit-of-work`). */
interface JoinedUnit {
  readonly executor: object;
}

export interface GuardedDbOptions<TSchema extends Record<string, unknown>> {
  /** The app's schema name in Postgres, also its service login (`kitstak_<app>`) and pool name. */
  readonly app: Parameters<typeof previewConnection>[2];
  /** The app's name in messages, e.g. `Crew`. */
  readonly label: string;
  /** Prefix of the global slots that keep the pools across dev hot reloads, e.g. `__kitstakCrew`. */
  readonly globalPrefix: string;
  /** The Drizzle schema of the handle. */
  readonly schema: TSchema;
  /** The plain role guarded statements run as, read on each check (`checkGuardRole` refuses a name that is not a plain identifier). */
  readonly guardRole: () => string;
  /** A workspace table of the app the probe reads and checks the write grants of, e.g. `crew.people`. */
  readonly probeTable: string;
  /** What to do when the plain role is not in the database, a full sentence. */
  readonly missingRoleHint: string;
  /** The migration file that holds the grants of the plain role. */
  readonly grantsFile: string;
  /** `DATABASE_URL`, read on each use. */
  readonly databaseUrl: () => string;
  /** The owner URL of the two login setup, or nothing. */
  readonly ownerDatabaseUrl: () => string | undefined;
  readonly poolMax: () => number;
  /** Throws when a Preview deployment points at a database it must not use (`@kitstak/auth/vercel-preview`). */
  readonly assertPool: () => void;
  /** Which of the two policies in the header this app runs. `standard` when left out. */
  readonly policy?: 'standard' | 'strict';
  /** The app's scope (`createDbScope`). */
  readonly scope: {
    readonly guardSetup: () => string | null;
    readonly dbGuardOn: () => boolean;
    readonly dbGuardRequired: () => boolean;
    readonly notePermissionDenied: (error: unknown) => void;
    readonly systemOrg: () => string | undefined;
    readonly currentDbScope: () => { org?: string | null } | null | undefined;
  };
  /** The app's units of work (`createUnitsOfWork`). */
  readonly units: {
    readonly current: () => JoinedUnit | null;
    readonly nestedTransaction: (unit: never) => unknown;
  };
}

const ROLE_NAME_RE = /^[a-z_][a-z0-9_]*$/;
const TABLE_NAME_RE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;
const NO_ORG = '00000000-0000-0000-0000-000000000000';

/** How long a failed check (strict: any definite check) is trusted before the next statement checks again. */
const GUARD_RECHECK_MS = 30_000;

/**
 * What Drizzle gets in place of the pool. A single statement runs inside its own short
 * transaction (it was its own transaction before, too). `connect()` is what Drizzle calls to
 * start `db.transaction`: the setup runs right after its `begin`. Statements that may run as the
 * owner (`asSystem`; outside production also the guard off or the plain role not usable) go to the owner pool.
 */
class GuardedPool extends pg.Pool {
  readonly #inner: pg.Pool;
  readonly #owner: () => pg.Pool;
  readonly #setupFor: (inner: pg.Pool) => Promise<string | null>;
  readonly #notePermissionDenied: (error: unknown) => void;
  readonly #noteGuardFailure: (inner: pg.Pool, error: unknown) => void;

  constructor(
    inner: pg.Pool,
    owner: () => pg.Pool,
    hooks: {
      setupFor: (inner: pg.Pool) => Promise<string | null>;
      notePermissionDenied: (error: unknown) => void;
      noteGuardFailure: (inner: pg.Pool, error: unknown) => void;
    },
  ) {
    super({ max: 1 });
    this.#inner = inner;
    this.#owner = owner;
    this.#setupFor = hooks.setupFor;
    this.#notePermissionDenied = hooks.notePermissionDenied;
    this.#noteGuardFailure = hooks.noteGuardFailure;
  }

  /** One promise based signature stands in for the overloads of pg.Pool.query (Drizzle only uses this form). */
  async guardedQuery(...args: QueryArgs): Promise<pg.QueryResult> {
    const setup = await this.#setupFor(this.#inner);
    if (setup === null) return this.#owner().query(...(args as [pg.QueryConfig, unknown[]]));
    const client = await this.#inner.connect();
    let broken: Error | undefined;
    try {
      await client.query(`BEGIN; ${setup}`);
      const result = await client.query(...(args as [pg.QueryConfig, unknown[]]));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      this.#notePermissionDenied(error);
      this.#noteGuardFailure(this.#inner, error);
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  /** Promise form only (Drizzle never passes a callback). */
  async guardedConnect(): Promise<pg.PoolClient> {
    const setup = await this.#setupFor(this.#inner);
    if (setup === null) return this.#owner().connect();
    const client = await this.#inner.connect();
    let begun = false;
    let released = false;
    const release = (error?: Error | boolean): void => {
      if (released) return;
      released = true;
      client.release(error);
    };
    const guarded = {
      query: async (...args: QueryArgs): Promise<pg.QueryResult> => {
        if (begun) {
          try {
            return await client.query(...(args as [pg.QueryConfig, unknown[]]));
          } catch (error) {
            this.#notePermissionDenied(error);
            throw error;
          }
        }
        const text = typeof args[0] === 'string' ? args[0] : args[0].text;
        if (!/^\s*begin\b/i.test(text)) {
          release();
          throw new DbGuardError('A guarded connection must start with begin.');
        }
        try {
          const result = await client.query(...(args as [pg.QueryConfig, unknown[]]));
          await client.query(setup);
          begun = true;
          return result;
        } catch (error) {
          this.#noteGuardFailure(this.#inner, error);
          // Drizzle sends `begin` outside its try and finally, so a failure here must clean up itself.
          await client.query('ROLLBACK').catch(() => undefined);
          release();
          throw error;
        }
      },
      release,
    };
    return guarded as unknown as pg.PoolClient;
  }
}
// The two methods Drizzle calls. Set on the prototype so the pg.Pool overload types stay as they are.
Object.defineProperty(GuardedPool.prototype, 'query', {
  value: GuardedPool.prototype.guardedQuery,
  writable: true,
  configurable: true,
});
Object.defineProperty(GuardedPool.prototype, 'connect', {
  value: GuardedPool.prototype.guardedConnect,
  writable: true,
  configurable: true,
});
// Drizzle tells a pool from a single client by `instanceof Pool` or by the class name. Keep the name through minifying.
Object.defineProperty(GuardedPool, 'name', { value: 'GuardedPool' });

/** The guard of one app: its pools, its role check and its guarded Drizzle handle. */
export function createGuardedDb<TSchema extends Record<string, unknown>>(options: GuardedDbOptions<TSchema>) {
  type Database = NodePgDatabase<TSchema>;
  const { app, label, probeTable, grantsFile, scope, units } = options;
  if (!ROLE_NAME_RE.test(app)) throw new Error('The guarded database needs a plain schema name.');
  if (!TABLE_NAME_RE.test(probeTable))
    throw new Error('The guarded database needs a plain probe table name.');

  const slots = globalThis as unknown as Record<string, unknown>;
  const slot = (name: string): string => `${options.globalPrefix}${name}`;
  /** Says what refused a workspace statement while the plain role cannot be used. */
  const strict = options.policy === 'strict';
  const refusal = strict
    ? `${label} cannot verify the workspace database role.`
    : `The database guard is not in force, so ${label} refuses to read or write workspace data. GET /api/health with the health token shows the reason.`;
  /** The last statement of the probe. The strict one also asks whether row security is active on every workspace table. */
  const writesProbe = strict
    ? [
        `select has_table_privilege('${probeTable}', 'INSERT')`,
        `            and has_table_privilege('${probeTable}', 'UPDATE')`,
        `            and has_table_privilege('${probeTable}', 'DELETE') as ok,`,
        `            row_security_active('${probeTable}') and not exists (`,
        '              select from pg_class c join pg_namespace n on n.oid=c.relnamespace',
        "              join pg_attribute a on a.attrelid=c.oid and a.attname='org_id' and not a.attisdropped",
        `              where n.nspname='${app}' and c.relkind in ('r','p') and not row_security_active(c.oid)`,
        '            ) as protected',
      ].join('\n')
    : `select has_table_privilege('${probeTable}', 'INSERT, UPDATE, DELETE') and has_schema_privilege('${app}', 'USAGE') as ok`;

  /* ---------------------------------------------------------- can the login use the plain role? */

  /**
   * Tries exactly what a guarded statement does, on one connection of `pool`, and rolls it back:
   * `BEGIN; SET LOCAL ROLE <role>; set_config('<app>.org_id', ...)`, then a read of the probe table
   * and `core.member` and a look at the write grants. Never throws. `role` is for tests with probe roles.
   */
  async function checkGuardRole(pool: pg.Pool, role: string = options.guardRole()): Promise<GuardRoleCheck> {
    if (!ROLE_NAME_RE.test(role))
      return {
        ready: false,
        definite: true,
        reason: 'The role name is not valid.',
        login: null,
        loginCanStepOut: null,
      };
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      return {
        ready: false,
        definite: false,
        reason: `The database did not answer (${error instanceof Error ? error.message : String(error)}).`,
        login: null,
        loginCanStepOut: null,
      };
    }
    let login: string | null = null;
    let loginCanStepOut: boolean | null = null;
    const no = (reason: string): GuardRoleCheck => ({
      ready: false,
      definite: true,
      reason,
      login,
      loginCanStepOut,
    });
    let broken: Error | undefined;
    try {
      const me = await client.query<{ login: string; step_out: boolean }>(
        `select current_user::text as login,
              (r.rolsuper or r.rolbypassrls or exists (
                 select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = '${app}' and c.relkind in ('r', 'p') and pg_has_role(current_user, c.relowner, 'USAGE'))) as step_out
         from pg_roles r where r.rolname = current_user`,
      );
      login = me.rows[0]?.login ?? null;
      loginCanStepOut = me.rows[0]?.step_out ?? null;
      if (restrictedLogin(options.databaseUrl()) && (login !== `kitstak_${app}` || loginCanStepOut !== false))
        return no(`Expected a restricted ${app} service login.`);
      const found = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        'select rolsuper, rolbypassrls from pg_roles where rolname = $1',
        [role],
      );
      const target = found.rows[0];
      if (!target) return no(`The role ${role} is not in the database. ${options.missingRoleHint}`);
      if (target.rolsuper || target.rolbypassrls)
        return no(
          `The role ${role} can skip row level security, so it would not keep workspaces apart. Run: ALTER ROLE ${role} NOSUPERUSER NOBYPASSRLS;`,
        );
      await client.query('BEGIN');
      try {
        try {
          await client.query(`SET LOCAL ROLE "${role}"`);
        } catch (error) {
          if ((error as { code?: string }).code === '42501') {
            return no(
              `The login ${login ?? 'of the app'} may not switch to ${role}. Run as a database admin: GRANT ${role} TO ${login ?? '<app login>'} WITH SET TRUE; (on PostgreSQL 15 and older: GRANT ${role} TO ${login ?? '<app login>'};)`,
            );
          }
          throw error;
        }
        await client.query(`SELECT set_config('${app}.org_id', '${NO_ORG}', true)`);
        try {
          await client.query(`select 1 from ${probeTable} limit 0`);
          await client.query('select 1 from core.member limit 0');
        } catch (error) {
          if ((error as { code?: string }).code === '42501')
            return no(
              `The role ${role} has no read grant on the ${app} tables or on core.member. Apply ${grantsFile} again as the owner of the tables.`,
            );
          throw error;
        }
        const writes = await client.query<{ ok: boolean; protected?: boolean }>(writesProbe);
        if (!writes.rows[0]?.ok)
          return no(
            `The role ${role} cannot add, change or remove rows in the ${app} tables. Apply ${grantsFile} again as the owner of the tables.`,
          );
        if (strict && !writes.rows[0].protected)
          return no(`Row security is inactive on a ${label} workspace table for ${role}.`);
        return { ready: true, definite: true, reason: null, login, loginCanStepOut };
      } finally {
        await client.query('ROLLBACK').catch((error: unknown) => {
          broken = error instanceof Error ? error : new Error(String(error));
          // Strict: a probe that could not be rolled back proves nothing, so the check is unsure.
          if (strict) throw broken;
        });
      }
    } catch (error) {
      return {
        ready: false,
        definite: false,
        reason: `The check could not finish (${error instanceof Error ? error.message : String(error)}).`,
        login,
        loginCanStepOut,
      };
    } finally {
      client.release(broken);
    }
  }

  /** What the last check found, kept per app pool (the app has one; tests make their own). */
  function guardRoleState(pool: pg.Pool): GuardRoleState {
    const states = (slots[slot('GuardRole')] ??= new WeakMap<pg.Pool, GuardRoleState>()) as WeakMap<
      pg.Pool,
      GuardRoleState
    >;
    let state = states.get(pool);
    if (!state) {
      state = { check: null, at: 0, pending: new Map() };
      states.set(pool, state);
    }
    return state;
  }

  function logGuardNotInForce(check: GuardRoleCheck): void {
    if (strict) {
      console.error(
        `[${app}] THE DATABASE GUARD IS NOT IN FORCE. ${check.reason ?? 'the plain role cannot be used.'} ` +
          (scope.dbGuardRequired()
            ? 'Workspace queries are blocked. '
            : 'Local owner fallback is enabled. ') +
          `${label} checks again every 30 seconds. GET /api/health with the health token shows the reason.`,
      );
      return;
    }
    console.error(
      `[${app}] THE DATABASE GUARD IS NOT IN FORCE. The guard is on, but ${check.reason ?? 'the plain role cannot be used.'} ` +
        (scope.dbGuardRequired()
          ? 'Until this is fixed every workspace query is refused. '
          : 'Until this is fixed every query runs as the login role, the same as with the flag off. ') +
        `${label} checks again every 30 seconds. GET /api/health with the health token shows the reason.`,
    );
  }

  /** Runs the check now (health check, tests) and keeps the answer for the guarded statements. */
  async function refreshGuardRole(pool: pg.Pool = getPool()): Promise<GuardRoleCheck> {
    const state = guardRoleState(pool);
    const found = await checkGuardRole(pool);
    if (strict) {
      // Strict: an unsure check forgets the answer it had.
      state.check = found.definite ? found : null;
      state.at = Date.now();
    } else if (found.definite) {
      state.check = found;
      state.at = Date.now();
    }
    if (!found.ready && scope.dbGuardOn()) logGuardNotInForce(found);
    return found;
  }

  /** Statements of one transaction depth that start at the same moment share one check. */
  function sharedCheck(state: GuardRoleState, check: () => Promise<GuardRoleCheck>): Promise<GuardRoleCheck> {
    const depth = transactionDepth();
    let pending = state.pending.get(depth);
    if (!pending) {
      pending = check().finally(() => state.pending.delete(depth));
      state.pending.set(depth, pending);
    }
    return pending;
  }

  /**
   * True when guarded statements may use the plain role. Standard: a ready answer is kept until a
   * statement is refused the role; a failed one for 30 seconds. An unsure answer (the database did
   * not answer) is not kept, and the statement goes ahead guarded, where it fails the same way.
   * Strict: any answer is kept for 30 seconds, concurrent statements share one check, and an
   * unsure answer goes ahead guarded only where the guard is not required (never in production).
   */
  async function guardRoleUsable(pool: pg.Pool): Promise<boolean> {
    const state = guardRoleState(pool);
    if (strict) {
      if (state.check && Date.now() - state.at < GUARD_RECHECK_MS) return state.check.ready;
      const found = await sharedCheck(state, () => refreshGuardRole(pool));
      return found.ready || (!scope.dbGuardRequired() && !found.definite);
    }
    if (state.check?.ready) return true;
    if (state.check && Date.now() - state.at < GUARD_RECHECK_MS) return false;
    const found = await sharedCheck(state, async () => {
      const checked = await checkGuardRole(pool);
      if (checked.definite) {
        state.check = checked;
        state.at = Date.now();
      }
      if (!checked.ready && checked.definite) logGuardNotInForce(checked);
      return checked;
    });
    return found.ready || !found.definite;
  }

  /** A guarded statement was refused the plain role itself: check again before the next one. */
  function noteGuardFailure(pool: pg.Pool, error: unknown): void {
    const found = error as { code?: unknown; message?: unknown } | null;
    if (found?.code === '42501' && typeof found.message === 'string' && /set role/i.test(found.message))
      guardRoleState(pool).check = null;
  }

  /** Is the guard in force right now? `requested`: the flag. `active`: the last check passed. */
  function dbGuardInForce(pool: pg.Pool = getPool()): {
    requested: boolean;
    active: boolean;
    check: GuardRoleCheck | null;
  } {
    const requested = scope.dbGuardOn();
    const check = guardRoleState(pool).check;
    return { requested, active: requested && Boolean(check?.ready), check };
  }

  /* ---------------------------------------------------------------------------- the guarded pool */

  /** The opening statement for this call chain, or null when it runs as the owner. Throws with no scope, and in production when the plain role cannot be used. */
  async function setupFor(inner: pg.Pool): Promise<string | null> {
    const setup = scope.guardSetup();
    if (setup === null) return null;
    if (await guardRoleUsable(inner)) return setup;
    if (scope.dbGuardRequired()) throw new DbGuardError(refusal);
    return null;
  }

  /** The app's pool on `DATABASE_URL`. Guarded statements always run here. */
  function getPool(): pg.Pool {
    options.assertPool();
    const transport = previewConnection(process.env, options.databaseUrl(), app);
    slots[slot('Pool')] ??= poolWithReserve(options.poolMax(), (max) =>
      createPgPool(transport.connectionString, {
        ...(transport.ssl ? { trustedCa: transport.ssl.ca } : {}),
        max,
        applicationName: `kitstak-${app}`,
      }),
    );
    return slots[slot('Pool')] as pg.Pool;
  }

  /**
   * The pool for work that runs as the owner: `asSystem`, better auth, and (outside production)
   * everything while the guard is off or not in force. The same pool as `getPool()` unless the
   * owner URL is set (the two login setup).
   */
  function getOwnerPool(): pg.Pool {
    options.assertPool();
    if (restrictedLogin(options.databaseUrl())) {
      // No owner fallback. Auth uses kitstak_auth, sibling reads retain the workspace.
      return (slots[slot('OwnerPool')] ??= scopePool(
        getPool(),
        options.databaseUrl(),
        scope.systemOrg,
      )) as pg.Pool;
    }
    const url = options.ownerDatabaseUrl();
    if (!url) return getPool();
    slots[slot('OwnerPool')] ??= poolWithReserve(options.poolMax(), (max) =>
      createPgPool(url, { max, applicationName: `kitstak-${app}-owner` }),
    );
    return slots[slot('OwnerPool')] as pg.Pool;
  }

  /** A guarded Drizzle handle over two pools (`getDb` uses the app's; tests pass probe logins). */
  function createGuardedHandle(appPool: pg.Pool, ownerPool: () => pg.Pool = () => appPool): Database {
    const handle: Database = drizzle(
      new GuardedPool(appPool, ownerPool, {
        setupFor,
        notePermissionDenied: scope.notePermissionDenied,
        noteGuardFailure,
      }),
      { schema: options.schema },
    );
    return countTransactions(handle);
  }

  function getDb(): Database {
    return (slots[slot('GuardedDb')] ??= createGuardedHandle(getPool(), getOwnerPool)) as Database;
  }

  /**
   * The agent write this call chain is part of (the app's units of work), or null. Only workspace
   * work joins it: `asSystem` work (tokens, entitlements) runs as the owner, so it stays on the pool.
   */
  function joinedUnit(): JoinedUnit | null {
    return scope.currentDbScope()?.org ? units.current() : null;
  }

  /**
   * Lazily-initialised shared database handle. With the guard on, every statement needs a scope.
   * Inside an agent write it is that write's transaction; everywhere else it is the pool.
   */
  const db: Database = new Proxy({} as Database, {
    get(_target, property, receiver) {
      const unit = joinedUnit();
      if (unit && property === 'transaction') return units.nestedTransaction(unit as never);
      const instance = unit ? unit.executor : getDb();
      const value: unknown = Reflect.get(instance, property, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
    },
  });

  return {
    checkGuardRole,
    refreshGuardRole,
    guardRoleUsable,
    dbGuardInForce,
    /** The words a refused workspace statement carries while the plain role cannot be used. */
    refusal,
    getPool,
    getOwnerPool,
    createGuardedDb: createGuardedHandle,
    getDb,
    db,
  };
}

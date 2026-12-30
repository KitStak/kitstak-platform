/**
 * The scope of an app's database guard: which workspace the current call chain may touch. One
 * implementation for the apps that guard their own schema with a plain role (Crew, Ledger, Pulse).
 * Each app binds it in `src/server/db/scope.ts` and `src/server/db/system.ts` with its role, its
 * workspace setting and its flag. No database driver in here, so anything on the server can import it.
 *
 *   scoped(fn)            every exported data function that is handed a DomainContext or an org
 *                         id is declared with it; the scope is that workspace for everything the
 *                         function awaits.
 *   withOrg(orgId, fn)    the same for code that has an org id and no function to wrap.
 *   asSystem(reason, fn)  Retains the workspace on the service login. Only for work that is cross
 *                         org by design (sign in, cron fan out, seeds, sibling schemas, health
 *                         checks). Each app lists its allowed callers in a test.
 *
 * The app's `src/server/db.ts` reads the scope and opens every statement with the plain role and
 * the workspace setting. A statement with no scope is refused there (`DbGuardError`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { countTransactions } from './reserve-pool';

/** The scope or the required database role could not be established. */
export class DbGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DbGuardError';
  }
}

export interface DbScopeOptions {
  /** The app's short name, as it reads in the log line of a refusal: `[crew] database guard refused a statement`. */
  readonly app: string;
  /** The plain role every guarded statement runs as: no login, owns nothing, cannot skip row level security. */
  readonly guardRole: string;
  /** The app's own workspace setting, read by its row level security policies (`crew.org_id`). `core.org_id` is always set too. */
  readonly orgSetting: string;
  /** The app's flag (`CREW_DB_GUARD`), read on every call. It can only turn the guard on, and only where it is not required. */
  readonly guardFlag: () => string | undefined;
  /**
   * The start of the app's global slot names (`__kitstakCrew`). The store is `<prefix>Scope` and the
   * refusals are `<prefix>GuardRefusals`, which the app's test setup reads by that name.
   */
  readonly globalPrefix: string;
}

type DbScope =
  | { readonly kind: 'org'; readonly orgId: string }
  | { readonly kind: 'system'; readonly reason: string; readonly orgId: string | undefined };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The role and the setting are written into the opening statement, so they are names from code and nothing else. */
const ROLE_NAME_RE = /^[a-z_][a-z0-9_]*$/;
const SETTING_NAME_RE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

interface ThenableLike {
  then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => unknown;
}
const isLazyThenable = (value: unknown): value is ThenableLike =>
  typeof value === 'object' &&
  value !== null &&
  !(value instanceof Promise) &&
  typeof (value as { then?: unknown }).then === 'function';

/**
 * A Drizzle query that is not awaited yet runs when someone awaits it, which may be after the
 * scope has ended. Starting it here keeps it inside the scope.
 */
function startInScope<T>(out: T): T {
  if (!isLazyThenable(out)) return out;
  return new Promise((resolve, reject) => out.then(resolve, reject)) as unknown as T;
}

/**
 * The guard is required in production (production builds deployed to preview included) and for
 * every `kitstak_` service login: no flag turns it off there, and the app's `db.ts` refuses a
 * statement instead of falling back to the login role.
 */
export function dbGuardRequired(): boolean {
  return (
    process.env.NODE_ENV === 'production' ||
    /^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')
  );
}

export function createDbScope(options: DbScopeOptions) {
  const { app, guardRole, orgSetting, guardFlag } = options;
  if (!ROLE_NAME_RE.test(guardRole))
    throw new DbGuardError('The role name of a database guard is not valid.');
  if (!SETTING_NAME_RE.test(orgSetting))
    throw new DbGuardError('The workspace setting of a database guard is not valid.');
  const scopeSlot = `${options.globalPrefix}Scope`;
  const refusalsSlot = `${options.globalPrefix}GuardRefusals`;
  const globalSlot = globalThis as unknown as Record<string, unknown>;
  /** One store per process (a global slot, because Next loads this module once per bundle layer). */
  const scopeStore = (globalSlot[scopeSlot] ??=
    new AsyncLocalStorage<DbScope>()) as AsyncLocalStorage<DbScope>;

  // Keep the tenant on sibling reads without reusing a domain transaction.
  function systemOrg(): string | undefined {
    return scopeStore.getStore()?.orgId;
  }

  /** Always true where the guard is required; elsewhere when the app's flag is 1, true or on. Read on every call, so a test can flip it. */
  function dbGuardOn(): boolean {
    if (dbGuardRequired()) return true;
    const flag = guardFlag()?.trim().toLowerCase();
    return flag === '1' || flag === 'true' || flag === 'on';
  }

  /** What the current async call chain runs as: an org id, 'system', or null when nothing set it. */
  function currentDbScope(): { org: string | null; system: boolean } | null {
    const scope = scopeStore.getStore();
    if (!scope) return null;
    return scope.kind === 'org' ? { org: scope.orgId, system: false } : { org: null, system: true };
  }

  /**
   * Runs `fn` with every `db` statement tied to one workspace. Inside another org scope the org
   * must be the same one: a call chain never changes workspace half way.
   */
  function withOrg<T>(orgId: string, fn: () => T): T {
    if (!UUID_RE.test(orgId)) throw new DbGuardError('The workspace id of a database scope must be a uuid.');
    const outer = scopeStore.getStore();
    const wanted = orgId.toLowerCase();
    if (outer?.orgId && outer.orgId !== wanted)
      throw new DbGuardError('A call for one workspace tried to act for another workspace.');
    if (outer?.kind === 'org') return startInScope(fn());
    return scopeStore.run({ kind: 'org', orgId: wanted }, () => startInScope(fn()));
  }

  /**
   * Service reads inherit their parent scope. Only bootstrap runs outside a workspace. Give the
   * reason in plain words. The app's guard test lists the allowed callers; a new one fails it.
   */
  function asSystem<T>(reason: string, fn: () => T, orgId = systemOrg()): T {
    if (orgId !== undefined && (!UUID_RE.test(orgId) || (systemOrg() && systemOrg() !== orgId.toLowerCase())))
      throw new DbGuardError('Invalid system workspace scope.');
    return scopeStore.run({ kind: 'system', reason, orgId: orgId?.toLowerCase() }, () => startInScope(fn()));
  }

  /**
   * Declares a domain function: everything it runs on `db` is tied to one workspace.
   *
   *   export const listJobs = scoped(async function listJobs(ctx: DomainContext, ...) { ... });
   *   export const logActivity = scoped(async function logActivity(executor, ctx, ...) { ... }, 1);
   *   export const loadSettings = scoped(async function loadSettings(orgId: string, ...) { ... });
   *
   * `at` is the position of the argument that names the workspace: a DomainContext or an org id.
   * A query builder that is returned without `await` is started inside the scope, so it cannot run
   * later with no scope.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic over any domain function shape
  function scoped<F extends (...args: any[]) => unknown>(fn: F, at = 0): F {
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      const arg = args[at] as { orgId?: unknown } | string | null | undefined;
      const orgId = typeof arg === 'string' ? arg : arg && typeof arg === 'object' ? arg.orgId : undefined;
      if (typeof orgId !== 'string')
        throw new DbGuardError(`${fn.name || 'A domain function'} was called without a workspace.`);
      return withOrg(orgId, () => (fn as (...inner: unknown[]) => unknown).apply(this, args));
    };
    Object.defineProperty(wrapped, 'name', { value: fn.name });
    Object.defineProperty(wrapped, 'length', { value: fn.length });
    return wrapped as unknown as F;
  }

  function noteRefusal(text: string): void {
    const refusals = (globalSlot[refusalsSlot] ??= []) as string[];
    refusals.push(text);
    if (refusals.length > 50) refusals.shift();
    console.error(`[${app}] database guard refused a statement`, text);
  }

  /**
   * "permission denied" under the plain role means a query reached for something outside the
   * guard's grants (a sibling schema, a core table). Loud on purpose: a fail soft reader may catch
   * the error, and it must still be seen.
   */
  function notePermissionDenied(error: unknown): void {
    const found = error as { code?: unknown; message?: unknown } | null;
    if (found && found.code === '42501')
      noteRefusal(`The plain role was refused: ${String(found.message)}\n${new Error().stack ?? ''}`);
  }

  /** Stacks of the statements the guard refused in this process (newest last). Tests read and clear it. */
  function dbGuardRefusals(clear = false): readonly string[] {
    const found = [...((globalSlot[refusalsSlot] as string[] | undefined) ?? [])];
    if (clear) globalSlot[refusalsSlot] = [];
    return found;
  }

  /** The statement that opens every guarded transaction, or null when the owner may run (guard off or `asSystem`). */
  function guardSetup(): string | null {
    if (!dbGuardOn()) return null;
    const scope = scopeStore.getStore();
    if (!scope) {
      const refusal = new DbGuardError(
        'A database statement ran with no workspace scope. Call it from a domain function that takes a DomainContext, or wrap cross workspace work in asSystem.',
      );
      noteRefusal(refusal.stack ?? refusal.message);
      throw refusal;
    }
    if (scope.kind === 'system') return null;
    return `SET LOCAL ROLE "${guardRole}"; SELECT set_config('${orgSetting}', '${scope.orgId}', true), set_config('core.org_id', '${scope.orgId}', true)`;
  }

  return {
    systemOrg,
    dbGuardRequired,
    dbGuardOn,
    currentDbScope,
    withOrg,
    asSystem,
    scoped,
    noteRefusal,
    notePermissionDenied,
    dbGuardRefusals,
    guardSetup,
  };
}

/* ------------------------------------------------------------------------------ the owner handle */

/**
 * The owner handle of an app, with no guard: the second escape hatch of the database guard, for
 * better auth only. `open` makes the Drizzle handle over the app's owner pool on first use; it is
 * kept in the global slot `slot` (`__kitstakCrewSystemDb`), one per process.
 */
export function createOwnerHandle<Db extends object>(slot: string, open: () => Db): Db {
  const globalSlot = globalThis as unknown as Record<string, Db | undefined>;
  const resolve = (): Db => (globalSlot[slot] ??= countTransactions(open()));
  return new Proxy({} as Db, {
    get(_target, property, receiver) {
      const instance = resolve();
      const value: unknown = Reflect.get(instance, property, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
    },
  });
}

export interface DbGuardStatus {
  /** The guard is asked for: always where it is required, elsewhere by the app's flag. */
  readonly on: boolean;
  /** The guard is asked for and the plain role works: statements run as the plain role right now. */
  readonly active: boolean;
  /**
   * The app's login can do what a guarded statement does (it really switches to the plain role in a
   * transaction that is rolled back), the role cannot skip row level security, and it holds its
   * grants. Checked fresh on every call.
   */
  readonly ready: boolean;
  /** Why `ready` is false, in plain words with the SQL to run. Null when ready. */
  readonly reason: string | null;
  readonly role: string;
  /** The login the app signs in as. */
  readonly login: string | null;
  /** The login itself skips row level security, so SQL that steps back out of the plain role sees every workspace. */
  readonly loginCanStepOut: boolean | null;
}

/** What the app's fresh check of the plain role answers, as far as the status needs it. */
interface GuardRoleAnswer {
  readonly ready: boolean;
  readonly reason: string | null;
  readonly login: string | null;
  readonly loginCanStepOut: boolean | null;
}

export interface DbGuardStatusOptions<Check extends GuardRoleAnswer> {
  readonly role: string;
  readonly dbGuardOn: () => boolean;
  /** The app's fresh check of the plain role. Never throws. */
  readonly refreshGuardRole: () => Promise<Check>;
  /**
   * Whether the plain role works right now, asked only when the guard is on. The apps differ here
   * and each keeps its own answer: Crew and Ledger read the check the guarded pool kept, Pulse
   * reads the fresh check.
   */
  readonly plainRoleWorks: (fresh: Check) => boolean;
}

/** The health check of the guard: is it enabled, can this login become the plain role, and is the guard in force right now? */
export function createDbGuardStatus<Check extends GuardRoleAnswer>(options: DbGuardStatusOptions<Check>) {
  /** The state of the guard, checked fresh. Never throws. */
  return async function dbGuardStatus(): Promise<DbGuardStatus> {
    const check = await options.refreshGuardRole();
    const on = options.dbGuardOn();
    return {
      on,
      active: on && options.plainRoleWorks(check),
      ready: check.ready,
      reason: check.reason,
      role: options.role,
      login: check.login,
      loginCanStepOut: check.loginCanStepOut,
    };
  };
}

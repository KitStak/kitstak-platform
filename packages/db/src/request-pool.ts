import { authMemberScope, requestActor } from './request-actor';
export { requestActor, runAsActor } from './request-actor';
import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { tenantSettings } from './tenant-settings';

// Multiple Next.js bundles share the pool. Only share the storage handle, never the request value.
const slot = globalThis as typeof globalThis & { __kitstakRequests?: AsyncLocalStorage<{ orgId?: string }> };
const requests = (slot.__kitstakRequests ??= new AsyncLocalStorage<{ orgId?: string }>());

/** Wrap the whole action or route, including membership resolution. Never use enterWith on a shared request chain. */
export function runRequest<A extends unknown[], R>(handler: (...args: A) => R) {
  return (...args: A): R => requests.run({}, handler, ...args);
}

export function requestOrg(fallback?: () => string | undefined) {
  const scope = requests.getStore();
  return scope ? scope.orgId : fallback?.();
}

/** Call only after authenticating membership. Server components use React's per-render cache separately. */
export function bindOrg(orgId: string) {
  const scope = requests.getStore();
  if (!scope) return;
  if (!orgId || (scope.orgId && scope.orgId !== orgId)) throw new Error('Unexpected workspace change');
  scope.orgId = orgId;
}

async function initialize(
  client: pg.PoolClient,
  orgId: string | undefined,
  actor: string | undefined,
  authMailKey?: string,
) {
  if (authMailKey) await client.query("select set_config('core.auth_mail_key',$1,true)", [authMailKey]);
  if (actor) await client.query("select set_config('core.actor_id',$1,true)", [actor]);
  if (orgId === undefined) await client.query('SET LOCAL ROLE kitstak_auth');
  else await drizzle(client).execute(tenantSettings(orgId));
}

type Args = [string | pg.QueryConfig, unknown[]?];

/**
 * Drizzle uses pool.query for standalone statements and connect + BEGIN for explicit transactions.
 * Stamp every transaction on its own connection, preserving Drizzle's isolation and savepoints.
 * Release poisoned clients on setup errors (Drizzle's BEGIN runs outside its finally block).
 */
export function restrictedLogin(url: string) {
  return /^kitstak_(crm|projects|portal|pulse|crew|ledger|wms)(\.|$)/.test(
    decodeURIComponent(new URL(url).username),
  );
}

export function scopePool(
  pool: pg.Pool,
  url: string,
  currentOrg: () => string | undefined,
  actorId: () => string | undefined = requestActor,
  authMailKey?: string,
): pg.Pool {
  if (!restrictedLogin(url)) return pool;

  async function query(...args: Args) {
    const member = authMemberScope();
    const orgId = member ? member.orgId : currentOrg();
    const actor = actorId() ?? requestActor();
    const client = await pool.connect();
    let discard = true;
    try {
      await client.query('BEGIN');
      await initialize(client, orgId, actor, authMailKey);
      const result = await client.query(...args);
      await client.query('COMMIT');
      discard = false;
      return result;
    } finally {
      if (discard) await client.query('ROLLBACK').catch(() => undefined);
      client.release(discard);
    }
  }

  async function connect() {
    const member = authMemberScope();
    const orgId = member ? member.orgId : currentOrg();
    const actor = actorId() ?? requestActor();
    const client = await pool.connect();
    let open = false;
    async function execute(...args: Args) {
      const text = (typeof args[0] === 'string' ? args[0] : args[0].text).trim();
      if (/^begin\b/i.test(text)) {
        if (open) throw new Error('Nested BEGIN is not supported');
        try {
          const result = await client.query(...args);
          open = true;
          await initialize(client, orgId, actor, authMailKey);
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          client.release(true);
          throw error;
        }
      }
      const result = await client.query(...args);
      if (/^(commit|rollback);?$/i.test(text)) open = false;
      return result;
    }
    return new Proxy(client, {
      get(target, key) {
        if (key === 'query') return execute;
        if (key === 'release') return (error?: Error | boolean) => client.release(error || open);
        return Reflect.get(target, key);
      },
    });
  }

  return new Proxy(pool, {
    get(target, key) {
      if (key === 'query') return query;
      if (key === 'connect') return connect;
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function runForOrg<T>(orgId: string, work: () => Promise<T>): Promise<T> {
  return runRequest(() => {
    bindOrg(orgId);
    return work();
  })();
}

interface MailSummary {
  readonly sent: number;
  readonly failed: number;
  readonly handled: number;
  readonly held?: number;
  readonly stopped?: string;
}

/** The scheduler may enumerate pending workspaces, but reads recipients only inside each scope. */
export async function scopedMail(
  url: string,
  pending: () => Promise<string[]>,
  deliver: () => Promise<MailSummary>,
): Promise<MailSummary> {
  if (!restrictedLogin(url)) return deliver();
  const counts = { sent: 0, failed: 0, handled: 0, held: 0 };
  for (const orgId of await pending()) {
    const result = await runForOrg(orgId, deliver);
    counts.sent += result.sent;
    counts.failed += result.failed;
    counts.handled += result.handled;
    counts.held += result.held ?? 0;
    if (result.stopped) return { ...counts, stopped: result.stopped };
  }
  return counts;
}

export function pendingWorkspaces(job: 'mail' | 'rules' | 'programs' | 'past_due' | 'events') {
  return sql`select org_id from core.workspaces_due(${job})`;
}

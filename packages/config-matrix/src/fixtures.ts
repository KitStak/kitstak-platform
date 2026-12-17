/**
 * Data setup for the matrix (CONFIGURATION_MATRIX.md section 5.1): a throwaway organization per
 * test file, its entitlement rows written for each configuration the way the product writes them
 * (CM-4), and an optional warehouse schema so sibling gates that need an installed WMS can answer.
 *
 * Talks to Postgres through its own `pg` pool, so every app's test can use it whatever driver the
 * app itself uses. Entitlement rows go through `@kitstak/entitlements` (`grantModule`,
 * `setEntitlement`, `revokeModule`), never through hand-written inserts.
 */
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import {
  ROLE_APPS,
  assignRole,
  listMemberRoles,
  templateAssignment,
  usesCoreRoles,
  type StoredScopes,
} from '@kitstak/db/member-roles';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  MODULES,
  clearEntitlementsCache,
  grantModule,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
  type Module,
} from '@kitstak/entitlements';
import type { AppState, StateVector } from './configurations';

/** The local default, the database of docs/billing/DEV.md. CI sets DATABASE_URL. */
const LOCAL_DATABASE_URL = 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';

export function matrixDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.DATABASE_URL?.trim() || LOCAL_DATABASE_URL;
}

/** One pool per test file. `max` stays small: the apps open their own pools beside it. */
export function matrixPool(url: string = matrixDatabaseUrl()): pg.Pool {
  return new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 2_000 });
}

/**
 * Whether the migrated database is there. Locally a missing database skips the matrix; in CI
 * (`CI=true`) it is an error, the rule every DB test follows (root CLAUDE.md).
 */
export async function matrixDatabaseReady(
  pool: pg.Pool,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  let ready = false;
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('core.entitlements') is not null and to_regclass('core.organization') is not null as ok",
    );
    ready = rows[0]?.ok === true;
  } catch {
    ready = false;
  }
  if (!ready && env.CI === 'true')
    throw new Error('The configuration matrix needs a migrated database (DATABASE_URL) in CI.');
  return ready;
}

export interface MatrixOrg {
  readonly orgId: string;
  readonly slug: string;
  readonly name: string;
  /** The organization's owner, made with it. */
  readonly userId: string;
  readonly userName: string;
  readonly userEmail: string;
  /** The warehouse schema when `provisionWarehouse` made one. */
  readonly warehouseSchema: string | null;
}

const UUID_HEX = /^[0-9a-f]{32}$/;

/** The label of a matrix org: lower case letters only (an app name, `fixtures`, `preview`). */
const MATRIX_LABEL = /^[a-z]+$/;

/**
 * The slug every matrix org gets: `matrix-<label>-<10 hex digits>`. A sign up can reach a slug of
 * this shape too ("Matrix Foods 0123456789"), so the preview runner also wants the owner's email
 * and the marker below before it touches an org.
 */
export const MATRIX_SLUG = /^matrix-[a-z]+-[0-9a-f]{10}$/;

/** The owner's email of a matrix org: its slug at the reserved `example.test` domain. */
export function matrixOwnerEmail(slug: string): string {
  return `${slug}@example.test`;
}

/**
 * The marker a matrix org carries in `core.organization.metadata`, under the private `kitstak` key.
 * No product path writes that key from a request (the org metadata guard of `@kitstak/auth` refuses
 * it on create and update), so only this code and a direct database write can set it.
 */
export const MATRIX_MARKER = { key: 'configMatrix', value: 'T-07' } as const;

export function matrixOrgMetadata(): string {
  return JSON.stringify({ kitstak: { [MATRIX_MARKER.key]: MATRIX_MARKER.value } });
}

/**
 * A new organization with one owner. The slug and email carry the label and a random suffix, so
 * two runs on one database never meet; the metadata carries the matrix marker.
 */
export async function createMatrixOrg(pool: pg.Pool, label: string): Promise<MatrixOrg> {
  if (!MATRIX_LABEL.test(label))
    throw new Error(`A matrix org label is lower case letters only, got ${label}`);
  const suffix = randomBytes(5).toString('hex');
  const slug = `matrix-${label}-${suffix}`;
  const name = `Matrix ${label} ${suffix}`;
  const userName = `Matrix Owner ${suffix}`;
  const userEmail = matrixOwnerEmail(slug);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const org = await client.query<{ id: string }>(
      'insert into core.organization (name, slug, metadata, created_at) values ($1, $2, $3, now()) returning id',
      [name, slug, matrixOrgMetadata()],
    );
    const user = await client.query<{ id: string }>(
      `insert into core."user" (name, email, email_verified, created_at, updated_at)
       values ($1, $2, true, now(), now()) returning id`,
      [userName, userEmail],
    );
    const orgId = org.rows[0]!.id;
    const userId = user.rows[0]!.id;
    await client.query(
      `insert into core.member (organization_id, user_id, role, created_at) values ($1, $2, 'owner', now())`,
      [orgId, userId],
    );
    await client.query('COMMIT');
    return { orgId, slug, name, userId, userName, userEmail, warehouseSchema: null };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Test runner only. A new owner's legacy membership supplies the initial authority.
 * Seed only the readers under test. Preview creation and plan changes never call this.
 */
export async function setupMatrixOwner(pool: pg.Pool, org: MatrixOrg): Promise<void> {
  const apps = ROLE_APPS.filter(usesCoreRoles);
  if (!apps.length) return;
  const { orgId, userId } = org;
  await drizzle(pool).transaction(async (tx) => {
    // Only the active owner of a throwaway fixture can bootstrap these assignments.
    const owner = await tx.execute(sql`select 1 from core.member m
      join core.organization o on o.id=m.organization_id join core."user" u on u.id=m.user_id
      where o.id=${orgId}::uuid and m.user_id=${userId}::uuid and m.role='owner'
      and o.slug=${org.slug} and o.metadata=${matrixOrgMetadata()} and u.email=${matrixOwnerEmail(org.slug)}
      for share of m`);
    if (!MATRIX_SLUG.test(org.slug) || org.slug.startsWith('matrix-preview-') || owner.rowCount !== 1)
      throw Error('Expected a disposable matrix owner');
    // A database with new-organization bootstrap enabled may already have these rows.
    const existing = await listMemberRoles(tx, orgId, userId);
    for (const app of apps) {
      const template = app === 'wms' ? 'wms.admin' : app + '.owner';
      if (existing.some((row) => row.app === app && row.template === template)) continue;
      const scopes: StoredScopes =
        app === 'crew'
          ? { site: 'all' }
          : app === 'projects'
            ? { project: 'all' }
            : app === 'wms'
              ? { warehouse: 'all', client: 'all' }
              : {};
      const ownerRole = templateAssignment(app, template, scopes);
      if (!ownerRole) throw Error('Missing owner template for ' + app);
      await assignRole(tx, {
        orgId,
        userId,
        app,
        template,
        scopes,
        grantor: {
          principal: { kind: 'session', orgId, userId, assignments: [ownerRole] },
          orgOwnerOrAdmin: true,
          appOwner: true,
          freshSession: true,
        },
      });
    }
  });
}

/**
 * Gives the organization an active warehouse: a `wms_<org hex>` schema with every table of the
 * platform `wms` schema (structure only, no rows, no foreign keys) and its `core.wms_tenants` row.
 * That is what every sibling gate asks before it reads WMS data ("installed", CR-5). The schema name
 * is checked against the tenant pattern and every identifier is quoted by Postgres (`format('%I')`).
 */
export async function provisionWarehouse(pool: pg.Pool, org: MatrixOrg): Promise<MatrixOrg> {
  const hex = org.orgId.replace(/-/g, '').toLowerCase();
  if (!UUID_HEX.test(hex)) throw new Error(`Not an organization id: ${org.orgId}`);
  const schema = `wms_${hex}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`select set_config('kitstak.matrix_schema', $1, true)`, [schema]);
    await client.query(`
      do $$
      declare
        target text := current_setting('kitstak.matrix_schema');
        t record;
      begin
        if target !~ '^wms_[0-9a-f]{32}$' then
          raise exception 'not a tenant schema: %', target;
        end if;
        execute format('create schema if not exists %I', target);
        for t in
          select table_name from information_schema.tables
           where table_schema = 'wms' and table_type = 'BASE TABLE'
        loop
          execute format('create table if not exists %I.%I (like wms.%I including defaults)', target, t.table_name, t.table_name);
        end loop;
      end $$`);
    await client.query(
      `insert into core.wms_tenants (org_id, schema_name, status, provisioned_at)
       values ($1, $2, 'active', now())
       on conflict (org_id) do update set schema_name = excluded.schema_name, status = 'active'`,
      [org.orgId, schema],
    );
    // The owner works in the warehouse, as provisioning makes them: an admin profile there. The
    // schema name was checked above (wms_ and 32 hex digits) and comes from this code, not input.
    await client.query(`insert into "${schema}".user_profiles (user_id, legacy_role) values ($1, 'admin')`, [
      org.userId,
    ]);
    await client.query('COMMIT');
    return { ...org, warehouseSchema: schema };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Removes the organization, its warehouse schema and its owner. Rows in app schemas cascade. */
export async function deleteMatrixOrg(pool: pg.Pool, org: MatrixOrg): Promise<void> {
  if (org.warehouseSchema) {
    const hex = org.warehouseSchema.slice('wms_'.length);
    // Only the schema provisionWarehouse made for this org: its own id's hex.
    if (UUID_HEX.test(hex) && hex === org.orgId.replace(/-/g, '').toLowerCase()) {
      // One client: the setting lives on its connection, so the drop must run on the same one.
      const client = await pool.connect();
      try {
        await client.query(`select set_config('kitstak.matrix_schema', $1, false)`, [org.warehouseSchema]);
        await client.query(
          `do $$ begin execute format('drop schema if exists %I cascade', current_setting('kitstak.matrix_schema')); end $$`,
        );
      } finally {
        client.release();
      }
    }
  }
  // Concurrent suites can deadlock while cascading organization deletes. PostgreSQL
  // rolls back this standalone statement, so only retry that statement, at most twice.
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('delete from core.organization where id = $1', [org.orgId]);
      break;
    } catch (error) {
      if (attempt >= 3 || (error as { code?: unknown } | null)?.code !== '40P01') throw error;
      await delay(50 * attempt);
    }
  }
  await pool.query('delete from core."user" where id = $1', [org.userId]);
}

/** How long before `now` a removal row's period ended: the row reads view only at once. */
const ENDED_MS = 60_000;

/**
 * Writes the organization's entitlement rows for a state vector (CM-4), then clears this process's
 * entitlement cache:
 *  - F: `grantModule`, an `active` manual row.
 *  - V: `setEntitlement` with the row a removal writes, `canceled`, source `stripe`, the period
 *    ending just before `now` (`packages/billing/src/server/sync.ts`).
 *  - L: `revokeModule`, a `canceled` manual row with `revoked_at` set (a staff revoke).
 *  - A: no row.
 * Rows of apps at A are deleted first, so the order of configurations does not matter.
 */
export async function applyStates(
  pool: pg.Pool,
  orgId: string,
  states: StateVector,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(pool) as unknown as EntitlementsDb;
  await pool.query('delete from core.entitlements where org_id = $1', [orgId]);
  for (const module of MODULES) await writeState(db, orgId, module, states[module], now);
  clearEntitlementsCache();
}

export async function writeState(
  db: EntitlementsDb,
  orgId: string,
  module: Module,
  state: AppState,
  now: Date,
): Promise<void> {
  switch (state) {
    case 'F':
      await grantModule(db, orgId, module, 'manual');
      return;
    case 'V':
      await setEntitlement(db, {
        orgId,
        module,
        status: 'canceled',
        source: 'stripe',
        periodEnd: new Date(now.getTime() - ENDED_MS),
        seats: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
      });
      return;
    case 'L':
      await revokeModule(db, orgId, module, 'manual');
      return;
    case 'A':
      return;
  }
}

/**
 * The e2e database and its snapshot, so a flow starts from the seed in about a second instead of a
 * 30 s `db:seed` (docs: apps/ledger/AGENTS.md, "Browser flows").
 *
 * - The e2e servers run against their own database (`kitstak_crewledger_e2e` beside the dev
 *   `kitstak_crewledger`, see `e2eDatabaseUrl` in env.ts), so a run never touches dev data.
 * - It is cloned from the dev database the first time, and again when the dev schema moved on (new
 *   migrations): every app's migrations in order, then the rows through `postgres_fdw`, all inside
 *   Postgres. The `ledger-load-fixture` org's 400k rows stay behind (no flow reads them).
 * - Global setup seeds the kitstak org once and copies every app table into the `e2e_snapshot`
 *   schema. A statement trigger on each table notes which tables a flow wrote; `restoreSnapshot()`
 *   puts back only those (delete, then copy from the snapshot, with triggers and foreign keys off for
 *   that transaction) and resets the sequences. One SQL call, no lost connections: the running
 *   servers keep their pools (the pool wedge trap, see the memory note on postgres-js).
 * - `core.session` is never put back, so the sessions saved for the run stay valid.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Client } from 'pg';
import { ROOT } from './env';

/** Every app schema the snapshot covers (WMS tenant schemas start with `wms_`). */
const APP_SCHEMA_SQL = `(n.nspname in ('core','crm','wms','pm','pulse','crew','ledger','drizzle') or n.nspname like 'wms\\_%')`;
const SNAPSHOT = 'e2e_snapshot';
/** Tables that are never put back: the sessions signed in during the run. */
const NEVER_RESTORED = ['core.session'];
/** The load test org: 400k Ledger rows no flow reads, left out of the clone (src/server/db/seed/load-fixture.ts). */
const LEFT_OUT_ORG = 'ledger-load-fixture';
/** The migration runners, in the order the schemas depend on each other (the memory note on the MCP test DB). */
const MIGRATIONS = [
  ['apps', 'crm', 'scripts', 'db-migrate.ts'],
  ['packages', 'db', 'scripts', 'db-migrate.ts'],
  ['apps', 'wms', 'src', 'server', 'db', 'migrate.ts'],
  ['apps', 'projects', 'scripts', 'db-migrate.ts'],
  ['apps', 'pulse', 'scripts', 'db-migrate.ts'],
  ['apps', 'crew', 'scripts', 'db-migrate.ts'],
  ['apps', 'ledger', 'scripts', 'db-migrate.ts'],
] as const;

function nameOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${encodeURIComponent(name)}`;
  return next.toString();
}

async function withClient<T>(url: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, application_name: 'kitstak-ledger-e2e' });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** A stable fingerprint of the app tables and their columns, to tell when the dev schema moved on. */
async function schemaFingerprint(url: string): Promise<string> {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ md5: string | null }>(
      `select md5(string_agg(k, ',' order by k collate "C")) as md5 from (
         select n.nspname || '.' || c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod) as k
           from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped and ${APP_SCHEMA_SQL}) cols`,
    );
    return rows[0]?.md5 ?? '';
  });
}

async function databaseExists(adminUrl: string, name: string): Promise<boolean> {
  return withClient(
    adminUrl,
    async (client) =>
      (await client.query('select 1 from pg_database where datname = $1', [name])).rowCount === 1,
  );
}

function runMigrations(url: string): void {
  const tsx = createRequire(path.join(ROOT, 'apps', 'ledger', 'package.json')).resolve('tsx/cli');
  const env = { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: url, DIRECT_URL: url };
  for (const parts of MIGRATIONS) {
    const script = path.join(ROOT, ...parts);
    const appDir =
      parts[0] === 'packages' ? path.join(ROOT, parts[0], parts[1]) : path.join(ROOT, parts[0], parts[1]);
    execFileSync(process.execPath, [tsx, script, url], { cwd: appDir, env, stdio: 'pipe', timeout: 300_000 });
  }
}

/** Copies every app row from the dev database (through postgres_fdw, server side) and sets the sequences. */
async function copyRows(sourceUrl: string, targetUrl: string): Promise<void> {
  const source = new URL(sourceUrl);
  await withClient(targetUrl, async (client) => {
    await client.query('create extension if not exists postgres_fdw');
    await client.query('drop server if exists e2e_source cascade');
    await client.query(
      `create server e2e_source foreign data wrapper postgres_fdw options (host '${source.hostname}', port '${source.port || '5432'}', dbname '${nameOf(sourceUrl)}')`,
    );
    await client.query(
      `create user mapping for current_user server e2e_source options (user '${decodeURIComponent(source.username)}', password '${decodeURIComponent(source.password)}')`,
    );
    const schemas = (
      await client.query<{ nspname: string }>(`select n.nspname from pg_namespace n where ${APP_SCHEMA_SQL}`)
    ).rows.map((row) => row.nspname);
    for (const schema of schemas) {
      await client.query(`drop schema if exists "e2e_src_${schema}" cascade`);
      await client.query(`create schema "e2e_src_${schema}"`);
      await client.query(`import foreign schema "${schema}" from server e2e_source into "e2e_src_${schema}"`);
    }
    const leftOut = await withClient(
      sourceUrl,
      async (src) =>
        (await src.query<{ id: string }>('select id from core.organization where slug = $1', [LEFT_OUT_ORG]))
          .rows[0]?.id ?? null,
    );
    const tables = await client.query<{ schema: string; name: string; cols: string; has_org: boolean }>(
      `select n.nspname as schema, c.relname as name,
              string_agg(quote_ident(a.attname), ', ' order by a.attnum) filter (where a.attgenerated = '') as cols,
              bool_or(a.attname = 'org_id') as has_org
         from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relkind = 'r' and ${APP_SCHEMA_SQL}
        group by 1, 2`,
    );
    await client.query('begin');
    await client.query(`set local session_replication_role = replica`);
    for (const table of tables.rows) {
      // Wipe what the migrations seeded, then take the dev rows (identity values kept).
      await client.query(`delete from "${table.schema}"."${table.name}"`);
      const skip =
        leftOut && table.has_org && table.schema !== 'core'
          ? ` where org_id is distinct from '${leftOut}'`
          : '';
      await client.query(
        `insert into "${table.schema}"."${table.name}" (${table.cols}) overriding system value select ${table.cols} from "e2e_src_${table.schema}"."${table.name}"${skip}`,
      );
    }
    await client.query('commit');
    const sequences = await withClient(
      sourceUrl,
      async (src) =>
        (
          await src.query<{ name: string; last_value: string | null; is_called: boolean }>(
            `select quote_ident(schemaname) || '.' || quote_ident(sequencename) as name, last_value::text, last_value is not null as is_called
           from pg_sequences where schemaname in ('core','crm','wms','pm','pulse','crew','ledger','drizzle') or schemaname like 'wms\\_%'`,
          )
        ).rows,
    );
    for (const seq of sequences) {
      if (seq.last_value !== null)
        await client.query(`select setval($1::regclass, $2::bigint, true)`, [seq.name, seq.last_value]);
    }
    for (const schema of schemas) await client.query(`drop schema "e2e_src_${schema}" cascade`);
    await client.query('drop server e2e_source cascade');
    await client.query('drop extension postgres_fdw');
    await client.query('vacuum analyze');
  });
}

/** The snapshot machinery: the dirty list, the trigger on each table, and the restore function. */
async function installTracking(url: string): Promise<void> {
  await withClient(url, async (client) => {
    await client.query(`create schema if not exists ${SNAPSHOT}`);
    // No unique index: two transactions noting the same table must never wait on each other.
    await client.query(`create unlogged table if not exists ${SNAPSHOT}.dirty (name text not null)`);
    await client.query(
      `create table if not exists ${SNAPSHOT}.tables (name text primary key, snap text not null, cols text not null)`,
    );
    await client.query(
      `create table if not exists ${SNAPSHOT}.sequences (name text primary key, last_value bigint, is_called boolean not null)`,
    );
    await client.query(`
      create or replace function ${SNAPSHOT}.mark_dirty() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
      declare qname text := quote_ident(tg_table_schema) || '.' || quote_ident(tg_table_name);
      begin
        if not exists (select 1 from ${SNAPSHOT}.dirty where name = qname) then
          insert into ${SNAPSHOT}.dirty (name) values (qname);
        end if;
        return null;
      end $$`);
    await client.query(`
      create or replace function ${SNAPSHOT}.restore() returns integer language plpgsql set search_path = pg_catalog as $$
      declare r record; n integer := 0;
      begin
        perform set_config('session_replication_role', 'replica', true);
        perform set_config('lock_timeout', '20s', true);
        for r in select t.name, t.snap, t.cols from ${SNAPSHOT}.tables t where t.name in (select d.name from ${SNAPSHOT}.dirty d) loop
          execute format('delete from %s', r.name);
          execute format('insert into %s (%s) overriding system value select %s from ${SNAPSHOT}.%I', r.name, r.cols, r.cols, r.snap);
          n := n + 1;
        end loop;
        delete from ${SNAPSHOT}.dirty;
        for r in select * from ${SNAPSHOT}.sequences loop
          if r.last_value is not null then perform setval(r.name::regclass, r.last_value, r.is_called); end if;
        end loop;
        return n;
      end $$`);
    const tables = await client.query<{ qname: string }>(
      `select quote_ident(n.nspname) || '.' || quote_ident(c.relname) as qname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'r' and ${APP_SCHEMA_SQL}`,
    );
    for (const { qname } of tables.rows) {
      if (NEVER_RESTORED.includes(qname)) continue;
      await client.query(
        `create or replace trigger e2e_dirty after insert or update or delete or truncate on ${qname} for each statement execute function ${SNAPSHOT}.mark_dirty()`,
      );
    }
  });
}

/**
 * Makes sure the e2e database exists with the dev schema. Clones it when it is missing or the dev
 * schema has columns it lacks. Returns true when it was (re)built, so saved sessions are stale.
 */
export async function ensureE2eDatabase(devUrl: string, e2eUrl: string): Promise<boolean> {
  const name = nameOf(e2eUrl);
  if (nameOf(devUrl) === name) throw new Error('The e2e database must not be the dev database.');
  const admin = withDatabase(e2eUrl, 'postgres');
  const exists = await databaseExists(admin, name);
  if (exists && (await schemaFingerprint(devUrl)) === (await schemaFingerprint(e2eUrl))) return false;
  await withClient(admin, async (client) => {
    if (exists) {
      const others = await client.query<{ application_name: string }>(
        'select application_name from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
        [name],
      );
      if (others.rowCount) {
        throw new Error(
          `The e2e database ${name} needs a rebuild (the dev schema changed), but ${others.rowCount} connection(s) use it (${[...new Set(others.rows.map((row) => row.application_name || 'unnamed'))].join(', ')}). Stop the e2e servers (Ledger: ports 3000, 3100, 3300, 3700, 3701; Crew: 3800) and run again.`,
        );
      }
      await client.query(`drop database "${name}"`);
    }
    await client.query(`create database "${name}"`);
  });
  process.stdout.write(`e2e: building ${name} from ${nameOf(devUrl)} (migrations, then rows)\n`);
  runMigrations(e2eUrl);
  await copyRows(devUrl, e2eUrl);
  await installTracking(e2eUrl);
  return true;
}

/** True when a snapshot was taken in this database. */
export async function hasSnapshot(url: string): Promise<boolean> {
  return withClient(
    url,
    async (client) =>
      (
        await client
          .query(
            `select to_regclass('${SNAPSHOT}.tables') is not null and exists (select 1 from ${SNAPSHOT}.tables) as ok`,
          )
          .catch(() => ({ rows: [{ ok: false }] }))
      ).rows[0]?.ok === true,
  );
}

/** The key the snapshot was taken under (see global-setup.ts), or null when there is none. */
export async function snapshotKey(url: string): Promise<string | null> {
  if (!(await hasSnapshot(url))) return null;
  return withClient(url, async (client) => {
    // A snapshot from before the key existed has no meta table: it counts as stale.
    const { rows: meta } = await client.query<{ ok: boolean }>(
      `select to_regclass('${SNAPSHOT}.meta') is not null as ok`,
    );
    if (!meta[0]?.ok) return null;
    const { rows } = await client.query<{ key: string }>(`select key from ${SNAPSHOT}.meta limit 1`);
    return rows[0]?.key ?? null;
  });
}

/** Copies every tracked table and sequence into the snapshot schema (after the seed, before the flows), under `key`. */
export async function takeSnapshot(url: string, key: string): Promise<void> {
  await installTracking(url);
  await withClient(url, async (client) => {
    await client.query('begin');
    await client.query(`create table if not exists ${SNAPSHOT}.meta (key text not null)`);
    await client.query(`truncate ${SNAPSHOT}.meta`);
    const old = await client.query<{ snap: string }>(`select snap from ${SNAPSHOT}.tables`);
    for (const { snap } of old.rows) await client.query(`drop table if exists ${SNAPSHOT}."${snap}"`);
    await client.query(`truncate ${SNAPSHOT}.tables, ${SNAPSHOT}.sequences`);
    const tables = await client.query<{ qname: string; snap: string; cols: string }>(
      `select quote_ident(n.nspname) || '.' || quote_ident(c.relname) as qname, 't' || c.oid as snap,
              string_agg(quote_ident(a.attname), ', ' order by a.attnum) filter (where a.attgenerated = '') as cols
         from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relkind = 'r' and ${APP_SCHEMA_SQL}
        group by 1, 2`,
    );
    for (const table of tables.rows) {
      if (NEVER_RESTORED.includes(table.qname)) continue;
      await client.query(
        `create unlogged table ${SNAPSHOT}."${table.snap}" as select ${table.cols} from ${table.qname}`,
      );
      await client.query(`insert into ${SNAPSHOT}.tables (name, snap, cols) values ($1, $2, $3)`, [
        table.qname,
        table.snap,
        table.cols,
      ]);
    }
    await client.query(
      `insert into ${SNAPSHOT}.sequences (name, last_value, is_called)
       select quote_ident(schemaname) || '.' || quote_ident(sequencename), last_value, last_value is not null
         from pg_sequences where schemaname in ('core','crm','wms','pm','pulse','crew','ledger','drizzle') or schemaname like 'wms\\_%'`,
    );
    await client.query(`delete from ${SNAPSHOT}.dirty`);
    await client.query(`insert into ${SNAPSHOT}.meta (key) values ($1)`, [key]);
    await client.query('commit');
  });
}

/** Puts back every table a flow wrote since the snapshot, and the sequences. Returns how many tables. */
export async function restoreSnapshot(url: string): Promise<number> {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ n: number }>(`select ${SNAPSHOT}.restore() as n`);
    return rows[0]?.n ?? 0;
  });
}

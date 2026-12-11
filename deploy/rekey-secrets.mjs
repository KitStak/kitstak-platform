/**
 * Re-encrypts the stored secrets of the CRM (webhook signing secrets, key WEBHOOK_KDF_SECRET) and of
 * the WMS (integration credentials, key INTEGRATION_KEY) from an old key to a new one, so either key
 * can rotate without losing what it encrypts (F-118). The whole procedure, with the env changes and
 * redeploys around this script, is in docs/DEPLOYMENT.md, "Rotating WEBHOOK_KDF_SECRET and
 * INTEGRATION_KEY".
 *
 * What it covers (every value is read and written in the format the app uses):
 *   --crm  crm.webhooks.secret_ciphertext                 `v1:<iv>:<tag>:<data>`, base64, AES-256-GCM
 *   --wms  in every warehouse schema (`wms` and each `wms_<32 hex>`):
 *          channel_connections.credentials_enc            `v1.<iv>.<tag>.<data>`, base64url, AES-256-GCM
 *          carrier_connections.credentials_enc
 *          apps.settings -> '__sealed'
 *          company_settings.defaults -> 'mail' -> 'secret'
 * The WMS single sign on cookie is encrypted with INTEGRATION_KEY too, but lives ten minutes in a
 * browser and is never stored, so there is nothing to re-encrypt.
 *
 * Inputs, all from the environment:
 *   DATABASE_URL                                        the database (with-prod-db.mjs sets it)
 *   OLD_WEBHOOK_KDF_SECRET, NEW_WEBHOOK_KDF_SECRET      for --crm (32+ characters each, as the CRM requires)
 *   OLD_INTEGRATION_KEY, NEW_INTEGRATION_KEY            for --wms (32 bytes as 64 hex characters or base64)
 * It refuses to run when a value is missing or malformed, or when the old and new key are the same.
 *
 * Dry run by default: for each location it counts the values already on the new key, the values the
 * old key opens (these get re-encrypted) and the values neither key opens, and lists row ids. It never
 * prints a plaintext, a key or a ciphertext. With --apply it re-encrypts, in one transaction per app,
 * every value the old key opens: each new ciphertext is decrypted again and compared with the
 * plaintext before it is written, and a row is only updated while it still holds the value that was
 * read. Values already on the new key are left alone, so a second run changes nothing. When any value
 * is unreadable it stops before writing, unless --leave-unreadable is given: those values then stay
 * as they are and are listed by id.
 *
 * Schema names come from the database (core.wms_tenants and pg_namespace) and are used only after
 * they match the WMS pattern (`wms` or `wms_<32 hex>`, as @kitstak/db/wms-tenants checks). Table and
 * column names are fixed in this file. Every value goes to Postgres as a parameter.
 *
 * Order matters: run --apply only after the CRM and WMS run with the NEW key as WEBHOOK_KDF_SECRET or
 * INTEGRATION_KEY and the OLD key as WEBHOOK_KDF_SECRET_PREVIOUS or INTEGRATION_KEY_PREVIOUS. A
 * deployment that knows only the old key cannot read what this script writes.
 *
 * Run (from the repo root; set KITSTAK_SECRETS to the file's full path from a worktree). Put the four
 * keys in this shell first without echoing them, for example in bash:
 *   read -rs OLD_WEBHOOK_KDF_SECRET && export OLD_WEBHOOK_KDF_SECRET   (and the same for the other three)
 * or in PowerShell 7: $env:OLD_WEBHOOK_KDF_SECRET = Read-Host -MaskInput 'old webhook KDF secret'
 *   node deploy/with-prod-db.mjs node deploy/rekey-secrets.mjs --crm --wms             dry run, changes nothing
 *   node deploy/with-prod-db.mjs node deploy/rekey-secrets.mjs --crm --wms --apply     re-encrypt
 *   node deploy/with-prod-db.mjs node deploy/rekey-secrets.mjs --crm --wms             check: 0 on the old key
 * Locally: DATABASE_URL=postgres://... node deploy/rekey-secrets.mjs --wms
 * Tests: node --test deploy/rekey-secrets.test.mjs
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Crypto: the same formats and key derivations as the apps -------------------------------------

/**
 * CRM webhook secrets (apps/crm/src/server/services/automations-webhooks.ts): the key is
 * sha256("kitstak:webhook-secret:v1:" + WEBHOOK_KDF_SECRET), the text `v1:<iv>:<tag>:<data>`, base64.
 */
export const crmCodec = {
  app: 'crm',
  keyName: 'WEBHOOK_KDF_SECRET',
  /**
   * The AES key for a KDF secret, or an error naming the variable (never the value). The secret is
   * used exactly as given, spaces and line breaks included, because the CRM hashes it untrimmed.
   */
  keyFrom(raw, name) {
    const text = raw ?? '';
    if (text.length < 32) throw new Error(`${name} must be at least 32 characters, as the CRM requires.`);
    return createHash('sha256').update(`kitstak:webhook-secret:v1:${text}`).digest();
  },
  seal(key, plaintext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [
      'v1',
      iv.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      data.toString('base64'),
    ].join(':');
  },
  /** The plaintext, or a thrown error when the format is wrong or the key does not open it. */
  open(key, payload) {
    const [version, iv, tag, data, extra] = String(payload).split(':');
    if (version !== 'v1' || !iv || !tag || !data || extra !== undefined) throw new Error('not a v1 value');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  },
};

/**
 * WMS integration vault (apps/wms/src/server/integrations/crypto.ts): the key is INTEGRATION_KEY
 * itself, 32 bytes as 64 hex characters or base64; the text `v1.<iv>.<tag>.<data>`, base64url.
 */
export const wmsCodec = {
  app: 'wms',
  keyName: 'INTEGRATION_KEY',
  keyFrom(raw, name) {
    const text = (raw ?? '').trim();
    const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
    if (key.length !== 32)
      throw new Error(`${name} must be 32 bytes, written as 64 hex characters or base64.`);
    return key;
  },
  seal(key, plaintext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      data.toString('base64url'),
    ].join('.');
  },
  open(key, payload) {
    const [version, iv, tag, data, extra] = String(payload).split('.');
    if (version !== 'v1' || !iv || !tag || !data || extra !== undefined) throw new Error('not a v1 value');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  },
};

export const CODECS = { crm: crmCodec, wms: wmsCodec };

/**
 * The old and new key of one app from the environment, as `{ old, new }` buffers. Throws, naming
 * variables only, when one is missing or malformed or when both give the same key.
 */
export function keysFromEnv(codec, env) {
  const oldName = `OLD_${codec.keyName}`;
  const newName = `NEW_${codec.keyName}`;
  const missing = [oldName, newName].filter((name) => !(env[name] ?? '').trim());
  if (missing.length > 0) throw new Error(`Set ${missing.join(' and ')} for --${codec.app}.`);
  const keys = { old: codec.keyFrom(env[oldName], oldName), new: codec.keyFrom(env[newName], newName) };
  if (timingSafeEqual(keys.old, keys.new))
    throw new Error(`${oldName} and ${newName} give the same key: there is nothing to rotate.`);
  return keys;
}

// Planning: what happens to each value ----------------------------------------------------------

/** `'new'` (already on the new key), `'old'` (the old key opens it) or `'unreadable'`. */
export function classify(codec, keys, value) {
  try {
    codec.open(keys.new, value);
    return 'new';
  } catch {
    // Not on the new key.
  }
  try {
    codec.open(keys.old, value);
    return 'old';
  } catch {
    return 'unreadable';
  }
}

/**
 * The plan for one location's rows (`{ id, value }`, value not null): ids already on the new key,
 * the rows to re-encrypt, and ids neither key opens. Row ids only leave this module.
 */
export function planRows(codec, keys, rows) {
  const plan = { onNew: [], toRekey: [], unreadable: [] };
  for (const row of rows) {
    const kind = classify(codec, keys, row.value);
    if (kind === 'new') plan.onNew.push(row.id);
    else if (kind === 'old') plan.toRekey.push(row);
    else plan.unreadable.push(row.id);
  }
  return plan;
}

/**
 * The new ciphertext for a value the old key opens. The new text is opened again with the new key
 * and must give the same plaintext, or this throws and nothing is written.
 */
export function rekeyValue(codec, keys, value) {
  const plaintext = codec.open(keys.old, value);
  const next = codec.seal(keys.new, plaintext);
  if (codec.open(keys.new, next) !== plaintext)
    throw new Error('A re-encrypted value did not decrypt back to the same text.');
  return next;
}

/** One line per location for the report: counts, then ids. No values, keys or ciphertext. */
export function describePlan(location, plan) {
  const lines = [
    `  ${location}: ${plan.onNew.length} on the new key, ${plan.toRekey.length} on the old key (re-encrypt), ${plan.unreadable.length} unreadable`,
  ];
  if (plan.toRekey.length > 0) lines.push(`    re-encrypt: ${plan.toRekey.map((row) => row.id).join(', ')}`);
  if (plan.unreadable.length > 0) lines.push(`    unreadable: ${plan.unreadable.join(', ')}`);
  return lines;
}

// Locations: fixed tables and columns, schema names validated ----------------------------------

/** The WMS schema pattern of @kitstak/db/wms-tenants (`isWmsSchemaName`). */
export const WMS_SCHEMA_RE = /^wms(_[0-9a-f]{32})?$/;

export function assertWmsSchemaName(name) {
  if (typeof name !== 'string' || !WMS_SCHEMA_RE.test(name))
    throw new Error(`Refusing a schema name that is not a WMS schema: ${JSON.stringify(name)}`);
  return name;
}

/**
 * The WMS schemas to visit, from the names the database listed: only names that pass the pattern,
 * each once, in order. Others are returned apart so the run can say it skipped them.
 */
export function wmsSchemasFrom(names) {
  const schemas = [...new Set(names.filter((name) => typeof name === 'string' && WMS_SCHEMA_RE.test(name)))];
  const skipped = names.filter((name) => !(typeof name === 'string' && WMS_SCHEMA_RE.test(name)));
  return { schemas: schemas.sort(), skipped };
}

/**
 * A location is `{ label, table, read(tx), write(tx, id, oldValue, newValue) }`. `read` returns
 * `{ id, value }` rows with a value; `write` returns how many rows it changed (1, or 0 when the row
 * no longer holds `oldValue`). `tx` is a postgres.js client or transaction. Identifiers go through
 * `tx(name)`, the postgres.js identifier helper, and only from this file or a checked schema name.
 */
export function crmLocations() {
  return [
    {
      label: 'crm.webhooks.secret_ciphertext',
      table: 'webhooks',
      schema: 'crm',
      read: (tx, lock) =>
        lock
          ? tx`SELECT id::text AS id, secret_ciphertext AS value FROM crm.webhooks
               WHERE secret_ciphertext IS NOT NULL ORDER BY id FOR UPDATE`
          : tx`SELECT id::text AS id, secret_ciphertext AS value FROM crm.webhooks
               WHERE secret_ciphertext IS NOT NULL ORDER BY id`,
      write: async (tx, id, oldValue, newValue) =>
        (
          await tx`UPDATE crm.webhooks SET secret_ciphertext = ${newValue}
                   WHERE id::text = ${id} AND secret_ciphertext = ${oldValue}`
        ).count,
    },
  ];
}

export function wmsLocations(schema) {
  const s = assertWmsSchemaName(schema);
  const lockSql = (tx, lock) => (lock ? tx`FOR UPDATE` : tx``);
  return [
    ...['channel_connections', 'carrier_connections'].map((table) => ({
      label: `${s}.${table}.credentials_enc`,
      table,
      schema: s,
      read: (tx, lock) =>
        tx`SELECT id::text AS id, credentials_enc AS value FROM ${tx(s)}.${tx(table)}
           WHERE credentials_enc IS NOT NULL ORDER BY id ${lockSql(tx, lock)}`,
      write: async (tx, id, oldValue, newValue) =>
        (
          await tx`UPDATE ${tx(s)}.${tx(table)} SET credentials_enc = ${newValue}
                   WHERE id::text = ${id} AND credentials_enc = ${oldValue}`
        ).count,
    })),
    {
      label: `${s}.apps.settings.__sealed`,
      table: 'apps',
      schema: s,
      read: (tx, lock) =>
        tx`SELECT key AS id, settings ->> '__sealed' AS value FROM ${tx(s)}.apps
           WHERE settings ->> '__sealed' IS NOT NULL ORDER BY key ${lockSql(tx, lock)}`,
      write: async (tx, id, oldValue, newValue) =>
        (
          await tx`UPDATE ${tx(s)}.apps
                   SET settings = jsonb_set(settings, '{__sealed}', to_jsonb(${newValue}::text))
                   WHERE key = ${id} AND settings ->> '__sealed' = ${oldValue}`
        ).count,
    },
    {
      label: `${s}.company_settings.defaults.mail.secret`,
      table: 'company_settings',
      schema: s,
      read: (tx, lock) =>
        tx`SELECT id AS id, defaults -> 'mail' ->> 'secret' AS value FROM ${tx(s)}.company_settings
           WHERE defaults -> 'mail' ->> 'secret' IS NOT NULL ORDER BY id ${lockSql(tx, lock)}`,
      write: async (tx, id, oldValue, newValue) =>
        (
          await tx`UPDATE ${tx(s)}.company_settings
                   SET defaults = jsonb_set(defaults, '{mail,secret}', to_jsonb(${newValue}::text))
                   WHERE id = ${id} AND defaults -> 'mail' ->> 'secret' = ${oldValue}`
        ).count,
    },
  ];
}

// One app: plan, then (with --apply) write in one transaction ----------------------------------

/**
 * Plans one app's locations and, with `apply`, re-encrypts inside one transaction. `db` is
 * `{ begin(fn), exists(tx, schema, table), locations }`: `begin` runs `fn(tx)` in a transaction that
 * rolls back when `fn` throws; `exists` says whether a table is there (an older schema may lack one).
 * Returns `{ lines, planned, rekeyed, unreadable, aborted }`. Never returns a value or a key.
 */
export async function rekeyApp(db, codec, keys, { apply = false, leaveUnreadable = false } = {}) {
  const lines = [];
  let planned = 0;
  let rekeyed = 0;
  let unreadable = 0;
  const work = async (tx, lock) => {
    const plans = [];
    for (const location of db.locations) {
      if (!(await db.exists(tx, location.schema, location.table))) {
        lines.push(`  ${location.label}: no such table, skipped`);
        continue;
      }
      const rows = await location.read(tx, lock);
      const plan = planRows(codec, keys, rows);
      plans.push({ location, plan });
      lines.push(...describePlan(location.label, plan));
    }
    planned = plans.reduce((n, { plan }) => n + plan.toRekey.length, 0);
    unreadable = plans.reduce((n, { plan }) => n + plan.unreadable.length, 0);
    return plans;
  };

  if (!apply) {
    await work(db.client, false);
    return { lines, planned, rekeyed, unreadable, aborted: false };
  }

  let aborted = false;
  await db.begin(async (tx) => {
    const plans = await work(tx, true);
    if (unreadable > 0 && !leaveUnreadable) {
      aborted = true;
      return;
    }
    for (const { location, plan } of plans)
      for (const row of plan.toRekey) {
        const next = rekeyValue(codec, keys, row.value);
        const changed = await location.write(tx, row.id, row.value, next);
        if (changed !== 1)
          throw new Error(
            `${location.label} row ${row.id} changed while this ran (${changed} rows updated). Nothing was written; run again.`,
          );
        rekeyed += 1;
      }
    // Read everything again in the same transaction: nothing may be left on the old key, and the
    // count of unreadable values must not have moved. Otherwise roll back.
    let left = 0;
    let stillUnreadable = 0;
    for (const { location } of plans) {
      const plan = planRows(codec, keys, await location.read(tx, false));
      left += plan.toRekey.length;
      stillUnreadable += plan.unreadable.length;
    }
    if (left !== 0 || stillUnreadable !== unreadable)
      throw new Error(
        `After re-encrypting, ${left} value(s) were still on the old key and ${stillUnreadable} unreadable (expected 0 and ${unreadable}). Rolled back; nothing was written.`,
      );
  });
  return { lines, planned, rekeyed, unreadable, aborted };
}

// Command line ----------------------------------------------------------------------------------

const FLAGS = ['--crm', '--wms', '--apply', '--leave-unreadable', '--help'];

/** `{ apps, apply, leaveUnreadable, help }` from argv, or a thrown error naming a bad flag. */
export function parseArgs(argv) {
  const unknown = argv.filter((arg) => !FLAGS.includes(arg));
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}. Use ${FLAGS.join(', ')}.`);
  const apps = ['crm', 'wms'].filter((app) => argv.includes(`--${app}`));
  const help = argv.includes('--help');
  if (!help && apps.length === 0) throw new Error('Say which keys rotate: --crm, --wms or both.');
  return {
    apps,
    apply: argv.includes('--apply'),
    leaveUnreadable: argv.includes('--leave-unreadable'),
    help,
  };
}

/** The database as `host:port/name`, without the user or password, so the person sees the target. */
export function describeDatabase(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname}`;
  } catch {
    throw new Error('DATABASE_URL is not a valid postgres:// URL.');
  }
}

/** postgres.js from the workspace (the deploy scripts have no package of their own). */
function loadPostgres() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const require = createRequire(path.join(root, 'packages', 'db', 'package.json'));
  const mod = require('postgres');
  return mod.default ?? mod;
}

async function main() {
  const { apps, apply, leaveUnreadable, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log('Usage: node deploy/rekey-secrets.mjs --crm|--wms [--apply] [--leave-unreadable]');
    console.log('See the header of deploy/rekey-secrets.mjs and docs/DEPLOYMENT.md.');
    return 0;
  }
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (!url) throw new Error('Set DATABASE_URL (node deploy/with-prod-db.mjs sets it for production).');
  const keys = Object.fromEntries(apps.map((app) => [app, keysFromEnv(CODECS[app], process.env)]));

  const postgres = loadPostgres();
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    onnotice: () => {},
    connect_timeout: 15,
    connection: { application_name: 'kitstak-rekey-secrets' },
  });
  const exists = async (tx, schema, table) => {
    const [row] = await tx`SELECT to_regclass(${`"${schema}"."${table}"`}) IS NOT NULL AS present`;
    return Boolean(row?.present);
  };

  /** The locations of one app, with a note for each listed schema that is skipped. */
  const locationsOf = async (app) => {
    if (app === 'crm') return { locations: crmLocations(), notes: [] };
    // Every schema that looks like a warehouse, and every schema core.wms_tenants names (any
    // status), so a warehouse still provisioning or left behind is covered too.
    const present = (await sql`SELECT nspname AS name FROM pg_namespace`).map((row) => row.name);
    const [{ tenants }] = await sql`SELECT to_regclass('core.wms_tenants') IS NOT NULL AS tenants`;
    const registered = tenants
      ? (await sql`SELECT schema_name AS name FROM core.wms_tenants`).map((row) => row.name)
      : [];
    const { schemas, skipped } = wmsSchemasFrom([
      ...present.filter((name) => WMS_SCHEMA_RE.test(name)),
      ...registered,
    ]);
    const visit = schemas.filter((schema) => present.includes(schema));
    const notes = [
      `  ${visit.length} warehouse schema(s)`,
      ...skipped.map(
        (name) => `  core.wms_tenants names ${JSON.stringify(name)}, not a WMS schema name: skipped`,
      ),
      ...schemas
        .filter((schema) => !present.includes(schema))
        .map((name) => `  ${name}: named in core.wms_tenants but the schema does not exist: skipped`),
    ];
    return { locations: visit.flatMap((schema) => wmsLocations(schema)), notes };
  };
  const dbFor = (locations) => ({ client: sql, begin: (fn) => sql.begin(fn), exists, locations });

  console.log(
    `${apply ? 'Re-encrypting' : 'Dry run (nothing changes; add --apply to re-encrypt)'}: ${apps.join(' and ')} on ${describeDatabase(url)}`,
  );
  try {
    // 1. Plan every app first, so an unreadable value anywhere stops the run before any write.
    const plans = [];
    for (const app of apps) {
      const { locations, notes } = await locationsOf(app);
      const result = await rekeyApp(dbFor(locations), CODECS[app], keys[app]);
      console.log(`${app.toUpperCase()}:`);
      for (const line of [...notes, ...result.lines]) console.log(line);
      plans.push({ app, locations, result });
    }
    const unreadable = plans.reduce((n, { result }) => n + result.unreadable, 0);
    if (!apply) {
      if (unreadable > 0)
        console.log(
          `--apply would stop before writing: ${unreadable} value(s) open with neither key (add --leave-unreadable to leave them as they are).`,
        );
      return 0;
    }
    if (unreadable > 0 && !leaveUnreadable) {
      console.error(
        `✗ ${unreadable} value(s) open with neither key. Nothing was written. Check the keys, or run again with --leave-unreadable to re-encrypt the rest and leave these as they are.`,
      );
      return 1;
    }

    // 2. One transaction per app. Each reads its rows again under a row lock and checks them again.
    let failed = false;
    for (const { app, locations } of plans) {
      const result = await rekeyApp(dbFor(locations), CODECS[app], keys[app], { apply, leaveUnreadable });
      if (result.aborted) {
        failed = true;
        console.error(
          `✗ ${app.toUpperCase()}: ${result.unreadable} value(s) became unreadable while this ran. Nothing was written for ${app.toUpperCase()}.`,
        );
      } else
        console.log(
          `${app.toUpperCase()}: re-encrypted ${result.rekeyed} value(s)${result.unreadable > 0 ? `, left ${result.unreadable} unreadable value(s) as they were` : ''}. Committed.`,
        );
    }
    return failed ? 1 : 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const selfPath = path.resolve(fileURLToPath(import.meta.url));
const isMain =
  process.platform === 'win32'
    ? invokedPath.toLowerCase() === selfPath.toLowerCase()
    : invokedPath === selfPath;
if (isMain) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      // Messages from this file name variables and ids only. A database error is printed by its
      // message, which never holds a bound parameter value.
      console.error(`\n✗ ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}

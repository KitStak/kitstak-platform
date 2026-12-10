/**
 * Builds the `kitstak_ledger_only` test database (docs/ledger/SPEC.md 13): `@kitstak/db` and the
 * Ledger migrations only, with no `crm`, `wms`, `pm` or `pulse` schema, so the fail soft tests can
 * prove every reader degrades when the sibling apps are not there.
 *
 * The shared auth tables (`core.user`, `core.organization`, `core.member`, ...) were born in the
 * CRM's first migrations and moved into `core` by its `0003_core_auth`, so the CRM journal runs
 * first and its `crm` schema is then dropped. What is left is what a Ledger only workspace has.
 *
 * Run with: pnpm --filter kitstak-ledger exec tsx scripts/ledger-only-db.ts [connection-string]
 * Default: postgres://postgres:postgres@127.0.0.1:5544/kitstak_ledger_only. Local hosts and a
 * database name ending in `_ledger_only` only; the database is dropped and made again each run.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import pg from 'pg';

const DEFAULT_URL = 'postgres://postgres:postgres@127.0.0.1:5544/kitstak_ledger_only';
const REPO = path.join(__dirname, '..', '..', '..');
/** This app's own tsx, so the script does not depend on how the workspace hoists packages. */
const TSX_CLI = createRequire(__filename).resolve('tsx/cli');
const SIBLING_SCHEMAS = ['crm', 'wms', 'pm', 'pulse'] as const;

function target(raw: string): { url: URL; name: string } {
  const url = new URL(raw);
  const name = url.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error(`Refusing ${url.hostname}: local databases only.`);
  if (!/_ledger_only$/.test(name))
    throw new Error(`Refusing database "${name}": the name must end in _ledger_only.`);
  return { url, name };
}

/**
 * Every connection variable points at the target too: the CRM script reads only the environment, and
 * each app's `.env.local` (which never overrides a set variable) names its own dev database.
 */
function migrate(script: string, url: string): void {
  const env = { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: url, DIRECT_URL: url };
  execFileSync(process.execPath, [TSX_CLI, script, url], {
    cwd: path.dirname(path.dirname(script)),
    stdio: 'inherit',
    env,
  });
}

async function main(): Promise<void> {
  const { url, name } = target(process.argv[2]?.trim() || DEFAULT_URL);
  const admin = new URL(url.toString());
  admin.pathname = '/postgres';
  const server = new pg.Client({ connectionString: admin.toString() });
  await server.connect();
  try {
    await server.query(`drop database if exists "${name}" with (force)`);
    await server.query(`create database "${name}"`);
  } finally {
    await server.end();
  }

  migrate(path.join(REPO, 'apps', 'crm', 'scripts', 'db-migrate.ts'), url.toString());
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query('drop schema if exists crm cascade');
    migrate(path.join(REPO, 'packages', 'db', 'scripts', 'db-migrate.ts'), url.toString());
    migrate(path.join(REPO, 'apps', 'ledger', 'scripts', 'db-migrate.ts'), url.toString());
    // Anything a shared migration made in a sibling schema goes too: this database has none of them.
    for (const schema of SIBLING_SCHEMAS) await client.query(`drop schema if exists "${schema}" cascade`);
    const left = await client.query<{ nspname: string }>(
      `select nspname from pg_namespace where nspname = any($1::text[])`,
      [SIBLING_SCHEMAS],
    );
    if (left.rows.length > 0)
      throw new Error(`Sibling schemas are still here: ${left.rows.map((row) => row.nspname).join(', ')}`);
    const ledger = await client.query<{ ok: boolean }>(
      `select to_regclass('ledger.invoices') is not null and to_regclass('core.organization') is not null as ok`,
    );
    if (!ledger.rows[0]?.ok) throw new Error('The ledger or core tables are missing after the migrations.');
  } finally {
    await client.end();
  }
  process.stdout.write(
    `ledger-only-db - ${name} ready: core, @kitstak/db and ledger; no ${SIBLING_SCHEMAS.join(', ')}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`ledger-only-db failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

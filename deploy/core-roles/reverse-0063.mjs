import { createHash, X509Certificate } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const caHash = '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7';
const sqlHash = '40b57fb479d3d7b82deafd03c4346a8f1d7f04e7db95e3c30fb3b9fb8edf80e7';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Current release only. Do not forward the environment, URL or SQL through argv.
export function settings(env, read = readFileSync) {
  if (env.KITSTAK_PUBLIC_ROLLBACK !== 'approved' || !env.PGSSLROOTCERT) throw Error('Approval or CA absent');
  const db = new URL(env.DATABASE_URL);
  if (
    db.protocol !== 'postgres:' ||
    db.hostname !== 'aws-1-us-west-1.pooler.supabase.com' ||
    db.username !== 'postgres.uvrcwgyzbtcujcbdwjom' ||
    db.port !== '5432' ||
    db.pathname !== '/postgres' ||
    !db.password ||
    db.search ||
    db.hash ||
    env.DIRECT_URL !== env.DATABASE_URL
  )
    throw Error('Wrong target');
  const ca = resolve(env.PGSSLROOTCERT);
  const cert = read(ca);
  if (digest(cert) !== caHash || !new X509Certificate(cert).ca) throw Error('Unexpected CA');

  return {
    PATH: env.PATH,
    ...(env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}),
    PGHOST: db.hostname,
    PGPORT: db.port,
    PGDATABASE: 'postgres',
    PGUSER: db.username,
    PGPASSWORD: decodeURIComponent(db.password),
    PGSSLROOTCERT: ca,
    PGSSLMODE: 'verify-full',
    PGGSSENCMODE: 'disable',
    PGCONNECT_TIMEOUT: '10',
    PGAPPNAME: 'kitstak-0063-inverse',
  };
}
export function inverse(read = readFileSync) {
  const sql = read(
    new URL('../data-fixes/2026-12-18-role-enabled-reverse.sql', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  if (digest(sql) !== sqlHash) throw Error('Inverse changed');
  if (!/^BEGIN;$/m.test(sql)) throw Error('Expected rollback transaction');
  return sql.replace(
    /^BEGIN;$/m,
    "BEGIN;\nSET LOCAL kitstak.allow_public_role_enabled_rollback = 'approved';",
  );
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const env = settings(process.env);
    const run = spawnSync(
      process.platform === 'win32'
        ? 'C:/Program Files/PostgreSQL/17/bin/psql.exe'
        : '/usr/lib/postgresql/17/bin/psql',
      ['-At', '-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
      {
        env,
        input: inverse() + "\nSELECT '0063-commit-confirmed';\n",
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    if (run.status !== 0 || run.stdout.trim() !== '0063-commit-confirmed') throw Error('Unconfirmed result');
    console.log(
      run.stderr.includes('Restored original 0050 definition and PUBLIC grant')
        ? 'Restored original 0050 definition and PUBLIC grant'
        : 'Verified original definition and grants',
    );
  } catch {
    console.error('0063 rollback unconfirmed. Reconcile state before any retry.');
    process.exitCode = 1;
  }
}

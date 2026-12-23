// Manual protected run only. No seed, database reset, production target or alias operation.
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkPreviewDatabaseUrl, PREVIEW_REF } from './preview-db.mjs';

export const apps = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];
const keys = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'DIRECT_URL'];
export function targets(project, app) {
  if (
    !apps.includes(app) ||
    project.name !== app ||
    project.rootDirectory !== 'apps/' + app ||
    !project.ssoProtection
  )
    throw Error('Wrong project');
  // A variable set for one git branch belongs to that branch's preview alone. It is never changed
  // here, and it doesn't stand in for the shared one, which must exist exactly once (F-166).
  const entries = project.env.filter(
    (e) => keys.includes(e.key) && e.target?.includes('preview') && !e.gitBranch,
  );
  if (
    new Set(entries.map((e) => e.key)).size !== entries.length ||
    !entries.some((e) => e.key === 'DATABASE_URL') ||
    entries.some(
      (e) =>
        e.target.length !== 1 ||
        e.type !== 'sensitive' ||
        e.customEnvironmentIds?.length ||
        !Number.isSafeInteger(e.updatedAt) ||
        !e.id,
    )
  )
    throw Error('Unexpected Preview targets');
  return entries
    .map(({ id, key, updatedAt, comment }) => ({ id, key, updatedAt, comment: comment ?? '' }))
    .sort((a, b) => keys.indexOf(b.key) - keys.indexOf(a.key));
}
export function serviceUrl(owner, app, key, password) {
  if (!checkPreviewDatabaseUrl(owner).ok || !apps.includes(app) || !keys.includes(key))
    throw Error('Wrong target');
  const url = new URL(owner);
  if (!/^aws-\d+-us-west-1\./.test(url.hostname)) throw Error('Wrong region');
  url.username = 'kitstak_' + app + '.' + PREVIEW_REF;
  url.password = password;
  url.port = key === 'DATABASE_URL' ? '6543' : '5432';
  return url.href;
}
// A generation is public metadata, independent of the password. Vercel saves
// the marker with the sensitive URL. Publish the runtime URL last.
const marker = /(?:^|\n)KitStak Preview v1 ([a-z]+) ([a-f0-9]{32})$/;
function provisioned(app, projectId, entries) {
  const primary = entries.at(-1);
  if (primary?.key !== 'DATABASE_URL') throw Error('Missing runtime URL');
  // Protected run 49968903016 published and verified this single Portal
  // entry before Postgres rejected ALTER ROLE SET. Never rotate it on retry.
  if (app === 'portal') {
    if (
      projectId !== 'prj_KggeRswyUVKK5XwzkJgZRuz6KoiM' ||
      entries.length !== 1 ||
      primary.id !== 'Np1aYPO8VuDo0CVB' ||
      primary.updatedAt !== 1797479416035
    )
      throw Error('Portal checkpoint changed');
    return true;
  }
  const match = primary.comment.match(marker);
  if (match) {
    if (match[1] !== app || !entries.every((e) => e.comment.split('\n').at(-1) === match[0].trim()))
      throw Error('Inconsistent Preview checkpoints');
    return true;
  }
  if (entries.some((e) => e.comment.includes('KitStak Preview v1')))
    throw Error('Partial Preview checkpoint');
  return false;
}
export async function bootstrap({ db, api, verify, owner }, { app, url, password, entries, projectId }) {
  if (!apps.includes(app) || !/^[a-f0-9]{72}$/.test(password)) throw Error('Unexpected service');
  const role = 'kitstak_' + app;
  const result = await db.query(
    "select coalesce('kitstak.preview_provisioned=v1'=any(rolconfig),false) as ready from pg_roles where rolname=$1 and rolcanlogin and not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication) and shobj_description(oid,'pg_authid')='KitStak restricted service v1'",
    [role],
  );
  if (result.rowCount !== 1) throw Error('Unexpected service login');
  const path = 'v9/projects/' + encodeURIComponent(projectId);
  const read = async () => {
    const project = await api(path);
    if (project.id !== projectId) throw Error('Unexpected Preview project');
    return targets(project, app);
  };
  const fresh = async () => {
    if (JSON.stringify(await read()) !== JSON.stringify(entries)) throw Error('Preview settings changed');
  };
  await fresh();
  if (provisioned(app, projectId, entries)) {
    console.log('Preserved existing Preview login', app);
    return;
  }
  if (result.rows[0].ready) throw Error('Legacy checkpoint requires review');
  // A partial generation requires operator reconciliation. Do not rotate an
  // already published credential or silently adopt a changed project.
  const tag = 'KitStak Preview v1 ' + app + ' ' + randomBytes(16).toString('hex');
  console.log('Bootstrapping Preview only', app);
  await db.query('alter role ' + role + " password '" + password + "'");
  await verify(url, role);
  for (const entry of entries) {
    const { id, key } = entry;
    const value = serviceUrl(owner, app, key, password);
    if (key !== 'DATABASE_URL') await verify(value, role);
    await fresh();
    const comment = [entry.comment, tag].filter(Boolean).join('\n');
    await api(path + '/env/' + encodeURIComponent(id), {
      value,
      target: ['preview'],
      type: 'sensitive',
      comment,
    });
    const updated = (await read()).find((e) => e.id === id && e.key === key);
    if (updated?.comment !== comment) throw Error('Missing Preview checkpoint');
    Object.assign(entry, updated);
  }
  await fresh();
  if (!provisioned(app, projectId, entries)) throw Error('Incomplete Preview checkpoint');
}
export function migrationEnv(owner) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: owner,
    DIRECT_URL: owner,
    DATABASE_URL_UNPOOLED: owner,
    BETTER_AUTH_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: randomBytes(36).toString('hex'),
    CI: 'true',
  };
}
// Keep this exception transaction-local and exclusive to the verified Preview pool.
export async function beginPreviewGuards(db, owner) {
  if (!checkPreviewDatabaseUrl(owner).ok) throw Error('Unexpected guard target');
  await db.query('begin');
  await db.query("set local lock_timeout='5s'");
  await db.query("set local kitstak.preview_quarantine='crm-149'");
}

export async function applyPreviewGuards(db, owner, scripts) {
  const registry = scripts.find(({ name }) => name === 'runtime')?.sql.split('$tables$');
  if (registry?.length !== 3) throw Error('Missing table registry');
  const tables = JSON.parse(registry[1]).crm.split(' ');
  if (!tables.includes('workspaces')) throw Error('Missing CRM registry');
  await beginPreviewGuards(db, owner);
  try {
    for (const { name, sql } of scripts) {
      console.log('Applying Preview guard', name);
      await db.query(sql);
    }
    const { rows } = await db.query(
      `select c.relrowsecurity and exists (
        select from pg_policy p where p.polrelid=c.oid and p.polname='runtime_quarantine'
        and not p.polpermissive and p.polcmd='*'
        and pg_get_expr(p.polqual,p.polrelid)='false'
        and pg_get_expr(p.polwithcheck,p.polrelid)='false'
        and (select count(*) from pg_roles r where r.rolname=any($2::text[]) and r.oid=any(p.polroles))=14
      ) as sealed from pg_class c where c.relnamespace='crm'::regnamespace
        and c.relkind in ('r','p') and not c.relname::text=any($1::text[])`,
      [
        tables,
        [
          ...apps.map((a) => 'kitstak_' + a),
          'kitstak_auth',
          'kitstak_scoped',
          'pm_app',
          'crm_app',
          'ledger_app',
          'pulse_app',
          'crew_app',
        ],
      ],
    );
    if (rows.length > 1 || rows.some((row) => row.sealed !== true)) throw Error('Unexpected CRM quarantine');
    console.log('Denied CRM relations', rows.length);
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}

async function run() {
  const { PREVIEW_DATABASE_URL: owner, PREVIEW_VERCEL_TOKEN: token } = process.env;
  if (!token || !checkPreviewDatabaseUrl(owner).ok || process.env.GITHUB_REF !== 'refs/heads/main')
    throw Error('Missing protected inputs');
  const { Client } = createRequire(new URL('../packages/db/package.json', import.meta.url))('pg');
  const api = async (path, body) => {
    const res = await fetch('https://api.vercel.com/' + path + '?slug=kitstakllc', {
      method: body ? 'PATCH' : 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw Error('Vercel request failed');
    return res.json();
  };
  const plan = [];
  for (const app of apps) {
    console.log('Checking Preview settings', app);
    const project = await api('v9/projects/' + app);
    const entries = targets(project, app);
    const password = randomBytes(36).toString('hex');
    console.log('::add-mask::' + password);
    plan.push({
      app,
      entries,
      password,
      projectId: project.id,
      url: serviceUrl(owner, app, 'DATABASE_URL', password),
    });
  }
  const db = new Client({ connectionString: owner, connectionTimeoutMillis: 15000 });
  await db.connect();
  try {
    const info = await db.query(
      "select current_user='postgres' and current_setting('server_version_num')::int>=160000 as ok",
    );
    if (!info.rows[0].ok) throw Error('Unexpected Preview server');
    const scripts = [
      'stage',
      'runtime',
      'bootstrap',
      'lookups',
      'work-queues',
      'portal',
      'wms',
      'preflight',
    ].map((name) => ({ name, sql: readFileSync('reviewed/deploy/tenant-guards/' + name + '.sql', 'utf8') }));
    for (const app of ['crm', 'wms', 'core', 'projects', 'pulse', 'crew', 'ledger']) {
      console.log('Preview migration', app);
      execFileSync('pnpm', ['--filter', app === 'core' ? '@kitstak/db' : 'kitstak-' + app, 'db:migrate'], {
        cwd: 'reviewed',
        env: migrationEnv(owner),
        stdio: 'ignore',
      });
    }
    await applyPreviewGuards(db, owner, scripts);
    const verify = async (url, role) => {
      const service = new Client({ connectionString: url, connectionTimeoutMillis: 20000 });
      try {
        await service.connect();
        const res = await service.query(
          'select current_user=session_user and session_user=$1 and not (rolsuper or rolbypassrls) as ok from pg_roles where rolname=session_user',
          [role],
        );
        if (!res.rows[0]?.ok) throw Error('Unexpected Preview pool login');
        console.log('Restricted Preview connection verified', role);
      } finally {
        await service.end();
      }
    };
    for (const item of plan) await bootstrap({ db, api, verify, owner }, item);
  } finally {
    await db.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run().catch((e) => {
    console.error('Stopped at the last reported Preview stage.', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : '');
    process.exitCode = 1;
  });

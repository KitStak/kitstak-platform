/**
 * The configuration matrix over HTTP, against a deployed environment (T-27 runs it on the Vercel
 * preview with enforcement on). For every configuration it writes one test organization's
 * entitlement rows in that environment's database, then calls each app's API with a signed in
 * owner's cookie and compares the answer with the oracle: a read gets 200 or a 402 for a locked
 * app; a write passes the plan gate at full access (any answer but a 402), gets `402 read_only`
 * while view only and `402 locked` when not in the plan.
 *
 * Make the test organization once (prints its id, slug and owner email):
 *
 *   DATABASE_URL=<preview database> pnpm --filter @kitstak/config-matrix preview --create-org
 *
 * Run the matrix (a `--` before the options, as in `pnpm preview -- --org ...`, is accepted too):
 *
 *   DATABASE_URL=<preview database> CONFIG_MATRIX_COOKIE='<Cookie header of the owner>' \
 *   pnpm --filter @kitstak/config-matrix preview --org <org id> \
 *     --url projects=https://<projects preview> --url crm=https://<crm preview> \
 *     [--routes <file>] [--set release|ci] [--only C-00,P-02] [--settle-ms 1500]
 *
 * Safety (src/preview-safety.ts):
 *  - DATABASE_URL must pass `checkPreviewDatabaseUrl` of deploy/preview-db.mjs: the session pooler
 *    of the preview Supabase project. Production, a local database and anything else are refused,
 *    and so is every run when that check cannot be loaded. CONFIG_MATRIX_ENVIRONMENT=production is
 *    refused as well.
 *  - It only touches an organization made by --create-org (`createMatrixOrg`): slug
 *    `matrix-<label>-<10 hex digits>`, every owner at `<slug>@example.test`, and the matrix marker in
 *    its metadata, which no sign up or settings page can write.
 *  - It puts that org's entitlement rows back as they were when it ends, also on Ctrl-C (SIGINT) and
 *    SIGTERM.
 * Exit codes: 0 every answer right, 1 a wrong answer, 2 refused or an error, 3 the rows could not be
 * put back (fix them by hand: the saved rows are printed), 130 or 143 stopped by a signal (rows put
 * back).
 * Optional: CONFIG_MATRIX_BYPASS, a Vercel protection bypass token sent as a header.
 * Results go to CONFIG_MATRIX_RESULTS_DIR (default ./config-matrix-results) as preview.json.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type pg from 'pg';
import { MODULES, type Module } from '@kitstak/entitlements';
import { CI_SET, RELEASE_SET, type Configuration } from '../src/configurations';
import { applyStates, createMatrixOrg, matrixPool } from '../src/fixtures';
import { reads } from './read-routes';
import { expectedApi } from '../src/oracle';
import {
  matrixOrgProblem,
  previewArgs,
  previewDatabaseProblem,
  previewExitCode,
  readMatrixOrgFacts,
  runThenRestore,
} from '../src/preview-safety';

interface Route {
  readonly read?: string;
  readonly write?: string;
}

/** Paths that exist today (GET for reads, POST for writes). Override with --routes. */
const DEFAULT_ROUTES: Partial<Record<Module, Route>> = {
  crm: { read: reads.crm, write: '/api/v1/boards' },
  projects: { read: reads.projects, write: '/api/v1/tasks' },
  pulse: { read: reads.pulse, write: '/api/v1/import' },
  crew: { read: reads.crew },
  ledger: { read: reads.ledger, write: '/api/v1/import' },
};

/** The refusal codes of each app's plan gate. */
const CODES: Record<Module, { locked: string; readOnly: string }> = {
  crm: { locked: 'entitlement.missing', readOnly: 'plan.read_only' },
  wms: { locked: 'ENTITLEMENT_MISSING', readOnly: 'PLAN_READ_ONLY' },
  projects: { locked: 'NOT_ENTITLED', readOnly: 'plan.read_only' },
  pulse: { locked: 'NOT_ENTITLED', readOnly: 'plan.read_only' },
  crew: { locked: 'NOT_ENTITLED', readOnly: 'plan.read_only' },
  ledger: { locked: 'NOT_ENTITLED', readOnly: 'plan.read_only' },
};

const LOG = '[config-matrix preview]';

function fail(message: string): never {
  console.error(`${LOG} ${message}`);
  process.exit(2);
}

async function call(
  base: string,
  app: Module,
  route: string,
  method: 'GET' | 'POST',
  orgId: string,
  signal: AbortSignal,
): Promise<string> {
  const headers: Record<string, string> = {
    cookie: process.env.CONFIG_MATRIX_COOKIE ?? '',
    origin: base,
    'content-type': 'application/json',
    // The CRM API reads the organization from this header (apps/crm/src/server/api.ts).
    'x-org-id': orgId,
  };
  if (process.env.CONFIG_MATRIX_BYPASS)
    headers['x-vercel-protection-bypass'] = process.env.CONFIG_MATRIX_BYPASS;
  const response = await fetch(new URL(route, base), {
    method,
    headers,
    redirect: 'manual',
    signal,
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  const text = await response.text();
  let code: string | undefined;
  try {
    const body = JSON.parse(text) as { error?: { code?: string } | string; code?: string };
    code = typeof body.error === 'string' ? body.code : (body.error?.code ?? body.code);
  } catch {
    code = undefined;
  }
  if (response.status === 402 && code === CODES[app].locked) return '402 locked';
  if (response.status === 402 && code === CODES[app].readOnly) return '402 read_only';
  if (response.status === 401 || response.status === 403) return `${response.status} (sign in or role)`;
  if (method === 'GET') return response.status >= 200 && response.status < 300 ? '200' : `${response.status}`;
  // A write past the gate: validation or success both mean the plan let it through.
  return response.status === 402 || response.status >= 500
    ? `${response.status} ${code ?? ''}`.trim()
    : '200';
}

/** Puts the org's entitlement rows back as they were, in one transaction. Throws when it cannot. */
async function restoreRows(pool: pg.Pool, orgId: string, saved: readonly unknown[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('delete from core.entitlements where org_id = $1', [orgId]);
    if (saved.length > 0)
      await client.query(
        'insert into core.entitlements select * from json_populate_recordset(null::core.entitlements, $1::json)',
        [JSON.stringify(saved)],
      );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface PreviewResult {
  configuration: string;
  app: Module;
  surface: string;
  expected: string;
  actual: string;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: previewArgs(process.argv.slice(2)),
    options: {
      'create-org': { type: 'boolean', default: false },
      org: { type: 'string' },
      url: { type: 'string', multiple: true },
      routes: { type: 'string' },
      set: { type: 'string', default: 'release' },
      only: { type: 'string' },
      'settle-ms': { type: 'string', default: '1500' },
    },
  });
  if (process.env.CONFIG_MATRIX_ENVIRONMENT === 'production') fail('refusing to run against production.');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail('set DATABASE_URL to the database of the environment under test.');
  // The address the pool uses is exactly the one checked here.
  const refused = await previewDatabaseProblem(databaseUrl);
  if (refused) fail(`refusing to run: ${refused}`);

  if (values['create-org']) {
    const pool = matrixPool(databaseUrl);
    try {
      const org = await createMatrixOrg(pool, 'preview');
      console.log(`${LOG} made organization ${org.orgId} (${org.slug}), owner ${org.userEmail}`);
    } finally {
      await pool.end();
    }
    return;
  }

  if (!process.env.CONFIG_MATRIX_COOKIE)
    fail("set CONFIG_MATRIX_COOKIE to the signed in owner's Cookie header.");
  if (!values.org) fail('pass --org <id> of the test organization (make one with --create-org).');
  const orgId = values.org;
  const bases = new Map<Module, string>();
  for (const entry of values.url ?? []) {
    const [app, base] = entry.split('=', 2) as [Module, string | undefined];
    if (!MODULES.includes(app) || !base) fail(`--url wants app=https://..., got ${entry}`);
    bases.set(app, base.replace(/\/+$/, ''));
  }
  if (bases.size === 0) fail('pass at least one --url app=https://...');
  const routes: Partial<Record<Module, Route>> = values.routes
    ? (JSON.parse(await readFile(values.routes, 'utf8')) as Partial<Record<Module, Route>>)
    : DEFAULT_ROUTES;
  for (const app of bases.keys()) {
    const route = routes[app];
    if (!route?.read && !route?.write)
      fail(`no read or write route for ${app}: add it to a --routes file (the defaults have none).`);
  }
  let set: readonly Configuration[] = values.set === 'ci' ? CI_SET : RELEASE_SET;
  if (values.only) {
    const wanted = new Set(values.only.split(','));
    set = set.filter((configuration) => wanted.has(configuration.id));
  }
  const settle = Number(values['settle-ms']);

  const pool = matrixPool(databaseUrl);
  pool.on('error', (error) => console.error(`${LOG} database connection error`, error));
  const facts = await readMatrixOrgFacts(pool, orgId);
  if (!facts) fail(`no organization ${orgId} in that database.`);
  const notMatrix = matrixOrgProblem(facts);
  if (notMatrix) fail(notMatrix);

  const saved = (await pool.query('select * from core.entitlements where org_id = $1', [orgId])).rows;
  const results: PreviewResult[] = [];
  const started = Date.now();
  const run = await runThenRestore({
    run: async (abort) => {
      for (const configuration of set) {
        if (abort.aborted) return;
        await applyStates(pool, orgId, configuration.states);
        await sleep(settle, undefined, { signal: abort });
        for (const [app, base] of bases) {
          const route = routes[app];
          if (route?.read)
            results.push({
              configuration: configuration.id,
              app,
              surface: 'api.read',
              expected: expectedApi(configuration.states, app, 'read'),
              actual: await call(base, app, route.read, 'GET', orgId, abort),
            });
          if (route?.write)
            results.push({
              configuration: configuration.id,
              app,
              surface: 'api.write',
              expected: expectedApi(configuration.states, app, 'write'),
              actual: await call(base, app, route.write, 'POST', orgId, abort),
            });
        }
      }
    },
    restore: () => restoreRows(pool, orgId, saved),
  });
  await pool.end().catch(() => undefined);

  if (!run.restored) {
    console.error(
      `${LOG} could not put the entitlement rows of ${orgId} back. Restore these rows by hand:`,
      run.restoreError,
    );
    console.error(JSON.stringify(saved, null, 2));
  }
  if (run.error) console.error(`${LOG} the run stopped with an error`, run.error);
  if (run.signal) console.error(`${LOG} stopped by ${run.signal}${run.restored ? '; rows put back' : ''}.`);

  const wrong = results.filter((result) => result.expected !== result.actual);
  if (!run.signal && !run.error) {
    const dir = process.env.CONFIG_MATRIX_RESULTS_DIR ?? 'config-matrix-results';
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'preview.json'),
      JSON.stringify(
        {
          task: 'T-07',
          layer: 'api over http',
          environment: process.env.CONFIG_MATRIX_ENVIRONMENT ?? 'preview',
          bases: Object.fromEntries(bases),
          configurations: set.length,
          calls: results.length,
          fail: wrong.length,
          restored: run.restored,
          ms: Date.now() - started,
          results,
        },
        null,
        2,
      ),
    );
    console.log(
      `${LOG} ${set.length} configurations, ${results.length} calls, ${wrong.length} wrong, ${Date.now() - started} ms`,
    );
    for (const result of wrong)
      console.log(
        `  ${result.configuration} ${result.app} ${result.surface}: expected ${result.expected}, got ${result.actual}`,
      );
  }
  process.exit(previewExitCode({ ...run, wrong: wrong.length }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(2);
});

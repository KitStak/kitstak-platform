/** CI only. The setup step verifies the selected plan and provisions both disposable databases. */
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { MatrixApp } from '../src/configurations';
import { httpDiagnostic, httpStep } from './http-diagnostic';
import { pairedCi, projectReads, type Manifest } from './paired';

import { wmsScenarios } from './wms-reads';
import { pulseScenarios } from './pulse-reads';
import { ledgerScenarios } from './ledger-reads';
import { extraProjectChecks } from './project-extra-reads';
import { crmChecks } from './crm-reads';
import { extraPulseChecks } from './pulse-extra-reads';
import { extraWmsChecks } from './wms-extra-reads';
import { crmRecordChecks } from './crm-record-reads';
import { projectsRecordChecks } from './projects-record-reads';
import { pulseRecordChecks } from './pulse-record-reads';
import { wmsRecordChecks } from './wms-record-reads';
import { wmsListChecks } from './wms-list-reads';
import { crewScenarios } from './crew-reads';

const origins = { baseline: 'http://127.0.0.1:3741', candidate: 'http://127.0.0.1:3742' } as const;
// Preserve known denial reasons even when the actual status or code regresses.
const KNOWN_CODES = new Set([
  'FORBIDDEN',
  'NOT_FOUND',
  'NOT_ENTITLED',
  'ENTITLEMENT_MISSING',
  'entitlement.missing',
  'plan.read_only',
]);
const northwind = 'northwind-robotics';
const maya = { email: 'maya@northwind-robotics.example', slug: northwind };
type Fixture = typeof maya;
type Case = Manifest['cases'][number];
export type Read = [Case['route'], 200 | 403 | 404, string?];
export type Scenario = [Fixture, string, ...Read[]];

const northwindAccounts = [
  ['maya', 'owner'],
  ['daniel', 'admin'],
  ['sofia', 'member1'],
  ['liam', 'member2'],
  ['hannah', 'member3'],
  ['ethan', 'member4'],
  ['aisha', 'viewer'],
  ['lucas', 'guest'],
] as const;

function northwindScenarios(reads: Read[], detail?: [Case['route'], string]): Scenario[] {
  return northwindAccounts.map(([alias, role]): Scenario => {
    const fixture = { email: alias + '@northwind-robotics.example', slug: northwind };
    const scenario: Scenario = [fixture, role, ...reads];
    if (detail)
      scenario.push(
        [detail[0], role === 'guest' ? 404 : 200, detail[1]],
        ...extraProjectChecks(role),
        ...projectsRecordChecks(role),
      );
    return scenario;
  });
}

const crmScenarios = northwindAccounts.map(([alias, role]): Scenario => {
  const member = role === 'guest' ? 403 : 200;
  const scenario: Scenario = [
    { email: alias + '@northwind-robotics.example', slug: northwind },
    role,
    ...crmChecks(role),
    ...crmRecordChecks(role),
    ['crm.boards', 200],
    ['crm.favorites', 200],
    ['crm.audit', role === 'owner' || role === 'admin' ? 200 : 403],
    ['crm.invitations', member],
    ['crm.members', member],
    ['crm.teams', member],
    ['crm.workspaces', member],
  ];
  for (const route of ['crm.board', 'crm.columns', 'crm.groups', 'crm.items'] as const)
    scenario.push([route, role === 'guest' ? 404 : 200, 'boardId']);
  return scenario;
});

const scenarios: Record<MatrixApp, Scenario[]> = {
  wms: wmsScenarios.map(([fixture, role, ...reads]): Scenario => [
    fixture,
    role,
    ...reads,
    ...extraWmsChecks(role),
    ...wmsRecordChecks(role),
    ...wmsListChecks(role),
  ]),
  ledger: ledgerScenarios,
  pulse: pulseScenarios.map(([fixture, role, ...reads]): Scenario => [
    fixture,
    role,
    ...reads,
    ...extraPulseChecks(role),
    ...pulseRecordChecks(role),
  ]),
  crew: crewScenarios,
  portal: northwindScenarios([
    ['portal.search', 200],
    ['portal.recent', 200],
  ]),
  crm: crmScenarios,
  projects: northwindScenarios(
    (Object.keys(projectReads) as (keyof typeof projectReads)[]).map((route) => [route, 200]),
    ['projects.project', 'projectId'],
  ),
};

// Parse the repository's demo defaults without importing the screenshot CLI.
// URLs, credentials, cookies and account identifiers are never taken from CI inputs.
async function demoPassword() {
  const source = await readFile(new URL('../../../deploy/dev/shot.mjs', import.meta.url), 'utf8');
  const defaults = source.match(/user: '([^']+)',\s*password: '([^']+)',/);
  if (!defaults || defaults[1] !== maya.email) throw Error('Unknown demo fixture');
  return defaults[2]!;
}

async function signIn(side: keyof typeof origins, fixture: Fixture, password: string) {
  const origin = origins[side];
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([name, value]) => name + '=' + value).join('; ');
  async function post(path: 'sign-in/email' | 'organization/set-active', body: Record<string, string>) {
    const step = httpStep(side, path === 'sign-in/email' ? 'sign-in' : 'organization');
    const response = await step.request(origin + '/api/auth/' + path, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
      headers: { origin, 'content-type': 'application/json', ...(jar.size ? { cookie: cookie() } : {}) },
      body: JSON.stringify(body),
    });
    if (response.status !== 200) throw step.invalid('Demo authentication failed', response.status);
    for (const item of response.headers.getSetCookie()) {
      const pair = item.split(';', 1)[0]!;
      const index = pair.indexOf('=');
      if (index <= 0) throw step.invalid('Invalid cookie', response.status);
      jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  }
  const login = await post('sign-in/email', { email: fixture.email, password });
  await login.body?.cancel();
  if (!jar.size) throw httpStep(side, 'sign-in').invalid('Missing session', login.status);
  const active = await post('organization/set-active', { organizationSlug: fixture.slug });
  const invalidOrg = httpStep(side, 'organization').invalid('Unexpected organization', active.status);
  const org = (await active.json().catch(() => {
    throw invalidOrg;
  })) as { id?: unknown; slug?: unknown };
  if (org?.slug !== fixture.slug || typeof org.id !== 'string') throw invalidOrg;
  return { cookie: cookie(), orgId: org.id };
}

async function recordFixtures(cases: Scenario[]) {
  const keys = new Set(
    cases.flatMap(([, , ...reads]) =>
      reads.flatMap(([route, , key]) => (route !== 'crew.me' && key ? [key] : [])),
    ),
  );
  async function load(path: string | undefined) {
    if (!path) throw Error('Missing fixture path');
    const input: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).length !== keys.size
    )
      throw Error('Invalid fixture');
    return input as Record<string, unknown>;
  }
  const base = await load(process.env.T08_BASE_FIXTURE);
  const next = await load(process.env.T08_NEXT_FIXTURE);
  const ids = new Map<string, string>();
  for (const key of keys) {
    const value = base[key];
    if (
      typeof value !== 'string' ||
      !(
        key === 'programKey'
          ? /^DUDE$/
          : key === 'projectKey'
            ? /^[A-Z][A-Z0-9]{1,5}$/
            : /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
      ).test(value) ||
      value !== next[key]
    )
      throw Error('Missing or mismatched record');
    ids.set(key, value);
  }
  if (new Set(ids.values()).size !== ids.size) throw Error('Expected distinct records');
  return ids;
}

// Match the plan envelopes used by preview.ts. WMS rejects missing profiles
// before reaching its entitlement gate, even for a locked organization.
function lockedCode(app: string) {
  if (app === 'wms') return 'ENTITLEMENT_MISSING';
  if (app === 'crm') return 'entitlement.missing';
  return 'NOT_ENTITLED';
}

export async function compareCi(app: string, base: string, next: string, state = 'F') {
  if (
    process.env.CONFIG_MATRIX_ENVIRONMENT === 'production' ||
    !Object.hasOwn(scenarios, app) ||
    !['F', 'V', 'L'].includes(state) ||
    (app === 'portal' && state !== 'F') ||
    ![base, next].every((v) => /^[a-f0-9]{7,40}$/.test(v)) ||
    base === next
  )
    throw Error('Invalid comparison');
  const plan = state === 'F' ? 'C-63' : state + '-' + app;
  const idPrefix = state === 'F' ? '' : state.toLowerCase() + '.';
  const cases = scenarios[app as MatrixApp];
  const ids = await recordFixtures(cases);
  const password = await demoPassword();
  const manifest: Manifest = {
    baseline: { revision: base, origins: { [app]: origins.baseline } },
    candidate: { revision: next, origins: { [app]: origins.candidate } },
    cases: [],
  };
  const sessions: Record<string, string> = {};
  for (const [i, [fixture, role, ...reads]] of cases.entries()) {
    // Each server allows ten sign-ins per minute. Keep the real limiter in place.
    if (i > 0 && i % 10 === 0) await pause(62_000);
    const key = (app + '_' + plan + '_' + role).toUpperCase().replaceAll('-', '_');
    sessions['T08_' + key + '_EMAIL'] = fixture.email;
    for (const side of ['baseline', 'candidate'] as const) {
      const session = await signIn(side, fixture, password);
      const prefix = 'T08_' + side.toUpperCase() + '_' + key;
      sessions[prefix + '_COOKIE'] = session.cookie;
      sessions[prefix + '_ORG_ID'] = session.orgId;
    }
    const locked = state === 'L' && !(app === 'wms' && role === 'unprovisioned');
    for (const [route, fullStatus, key] of reads) {
      // Projects fileRoute requires full access, including for this missing report.
      const deniedByPlan = locked || (state === 'V' && route === 'projects.program-report');
      const expected = deniedByPlan ? 402 : fullStatus;
      const expectedCrewRole = route === 'crew.me' && !locked ? key : undefined;
      const record = key && route !== 'crew.me' ? ids.get(key) : undefined;
      const id = idPrefix + route + '.' + role + (record ? '.' + key!.toLowerCase() : '');
      if (record) sessions['T08_' + id.toUpperCase().replace(/[.-]/g, '_') + '_FIXTURE'] = record;
      manifest.cases.push({
        id,
        route,
        plan,
        role,
        expected,
        expectedCrewRole,
        ...(deniedByPlan ? { expectedCode: lockedCode(app) } : {}),
        ...(expected === 404 ? { expectedCode: 'NOT_FOUND' } : {}),
        ...(expected === 403 ? { expectedCode: 'FORBIDDEN' } : {}),
      });
    }
  }
  // These reads can schedule a program sweep. Finish ordinary reads for all roles first.
  if (app === 'projects') {
    const sweep = new Set<string>([
      'projects.programs',
      'projects.today',
      'projects.program',
      'projects.notifications',
    ]);
    manifest.cases.sort((a, b) => Number(sweep.has(a.route)) - Number(sweep.has(b.route)));
  }
  const report = await pairedCi(manifest, sessions, ids.get('hiddenWarehouseId'));
  // Never publish arbitrary server-supplied strings in CI artifacts.
  for (const result of report.results) {
    for (const response of [result.baseline, result.candidate]) {
      if (response.code && !KNOWN_CODES.has(response.code)) response.code = 'OTHER';
    }
  }
  return report;
}

async function main() {
  const [app] = process.argv.slice(2);
  const { T08_BASE_REVISION: base, T08_NEXT_REVISION: next, T08_REPORT_PATH: path } = process.env;
  if (!app || process.argv.length !== 3 || !base || !next || !path) throw Error('Missing inputs');
  const report = await compareCi(app, base, next, process.env.T08_STATE);
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`T-08 ${app} HTTP comparison: ${report.pairs} pairs, ${report.failed} failed`);
  if (report.failed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    const diagnostic = httpDiagnostic(error);
    if (diagnostic) console.error(diagnostic);
    console.error('Paired HTTP run refused or incomplete. Check the local servers and seeded fixtures.');
    process.exitCode = 2;
  });
}

/**
 * T-08 local characterization. Fixtures, plans and cookies are provisioned outside
 * this process. Never follow redirects or accept a path or write body from a manifest.
 */
import { RELEASE_SET, type MatrixApp } from '../src/configurations';
import {
  approvedHttp,
  approvedBaselineData,
  missingRouteAnswer,
  planReadSinceBaseline,
  routeAbsentAtBaseline,
  supervisorHistory,
  type HttpDecision,
} from './approved-http';
import { supervisorHeader, zipHeader } from './download-checks';
import { recordReads, validRecordRead } from './record-reads';
import { httpStep } from './http-diagnostic';
import { reads } from './read-routes';

import { wmsReads } from './wms-reads';
import { pulseReads, validPulseRead } from './pulse-reads';
import { ledgerReads, validLedgerRead } from './ledger-reads';
import { extraProjectReads, validExtraProjectRead } from './project-extra-reads';
import { crmReads, validCrmRead } from './crm-reads';
import { extraPulseReads, validExtraPulseRead } from './pulse-extra-reads';
import { extraWmsReads, validExtraWmsRead } from './wms-extra-reads';
import { crewReads } from './crew-reads';

type Route = {
  app: MatrixApp;
  path: string;
  permission: string;
  format?: 'csv' | 'zip';
  method?: 'POST';
};
const projectRead = (path: string): Route => ({ app: 'projects', path, permission: 'core.org.read' });
export const projectReads = {
  'projects.people': projectRead('/api/v1/people'),
  'projects.notifications': projectRead('/api/v1/notifications'),
  'projects.unread': projectRead('/api/v1/notifications/unread'),
  'projects.timer': projectRead('/api/v1/time/running'),
  'projects.recents': projectRead('/api/v1/recents'),
  'projects.forms': projectRead('/api/v1/forms'),
  'projects.automations': projectRead('/api/v1/automations'),
  'projects.runs': projectRead('/api/v1/automations/runs'),
  'projects.goals': projectRead('/api/v1/goals'),
  'projects.spaces': projectRead('/api/v1/spaces'),
  'projects.labels': projectRead('/api/v1/labels'),
  'projects.dashboards': projectRead('/api/v1/dashboards'),
  'projects.search': projectRead('/api/v1/search?q=demo'),
  'projects.projects': projectRead(reads.projects),
  'projects.my-tasks': projectRead('/api/v1/my-tasks'),
  'projects.me': projectRead('/api/v1/me'),
};

export const routes = {
  ...recordReads,
  ...extraProjectReads,
  ...crmReads,
  ...extraPulseReads,
  ...extraWmsReads,
  ...crewReads,
  ...ledgerReads,
  ...pulseReads,
  ...wmsReads,
  'crm.audit': { app: 'crm', path: '/api/v1/audit-log', permission: 'audit:read' },
  'crm.favorites': { app: 'crm', path: '/api/v1/favorites', permission: 'org:read' },
  'crm.invitations': { app: 'crm', path: '/api/v1/invitations', permission: 'member:read' },
  'crm.members': { app: 'crm', path: '/api/v1/members', permission: 'member:read' },
  'crm.teams': { app: 'crm', path: '/api/v1/teams', permission: 'team:read' },
  'crm.workspaces': { app: 'crm', path: '/api/v1/workspaces', permission: 'workspace:read' },
  'crm.columns': { app: 'crm', path: '/api/v1/boards/:id/columns', permission: 'board:read' },
  'crm.groups': { app: 'crm', path: '/api/v1/boards/:id/groups', permission: 'board:read' },
  'crm.items': { app: 'crm', path: '/api/v1/boards/:id/items', permission: 'item:read' },
  'crm.board': { app: 'crm', path: '/api/v1/boards/:id', permission: 'board:read' },
  'crm.boards': { app: 'crm', path: reads.crm, permission: 'board:read' },
  ...projectReads,
  'projects.project': { app: 'projects', path: '/api/v1/projects/:id', permission: 'project:read' },
  'portal.recent': { app: 'portal', path: '/api/search/recent', permission: 'canSearch' },
  'portal.search': { app: 'portal', path: '/api/search', permission: 'canSearch', method: 'POST' },
} satisfies Record<string, Route>;

// This write is never selectable from the local manifest route table.
const guestTeam: Route = { app: 'crm', path: '/api/v1/teams', permission: 'team:write', method: 'POST' };
type Side = 'baseline' | 'candidate';
type Target = { revision: string; origins: Partial<Record<MatrixApp, string>> };
type Probe = {
  id: string;
  route: keyof typeof routes;
  role: string;
  plan: string;
  expected: 200 | 402 | 403 | 404;
  expectedCode?: string;
  expectedCrewRole?: string;
};
export type Manifest = Record<Side, Target> & { cases: Probe[] };
type Env = Readonly<Record<string, string | undefined>>;
const slug = (value: string) => value.toUpperCase().replace(/[.-]/g, '_');
const label = /^[a-z][a-z0-9._-]{0,70}$/;
const codePattern = /^[A-Za-z][A-Za-z0-9._-]{0,62}$/;
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function prepare(target: Target, side: Side, c: CiProbe, route: Route, env: Env) {
  const origin = target.origins[route.app];
  check(
    origin &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
      new URL(origin).origin === origin &&
      Number(new URL(origin).port) >= 1024,
    'Explicit loopback origin required',
  );
  const key = slug([route.app, c.plan, c.role].join('_'));
  const prefix = 'T08_' + side.toUpperCase() + '_' + key;
  const cookie = env[prefix + '_COOKIE'];
  const email = env['T08_' + key + '_EMAIL'];
  const org = env[prefix + '_ORG_ID'] ?? env['T08_' + key + '_ORG_ID'];
  check(cookie && /^[\x20-\x7e]+$/.test(cookie) && cookie.includes('='), 'Missing local session cookie');
  check(
    email && /^[^\s@]+@(?:example\.test|[a-z0-9.-]+\.example)$/i.test(email),
    'Missing synthetic fixture email',
  );
  check(org && /^[a-zA-Z0-9_-]{1,80}$/.test(org), 'Missing fixture organization');
  let path = route.path;
  let fixtureId;
  if (path.includes(':id')) {
    const id = env['T08_' + slug(c.id) + '_FIXTURE'];
    check(id && /^[A-Za-z0-9_-]{1,80}$/.test(id), 'Missing synthetic fixture ID');
    fixtureId = id;
    path = path.replaceAll(':id', id);
  }
  return { side, origin, cookie, email, org, path, fixtureId };
}

type RequestFixture = ReturnType<typeof prepare>;
function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

type CiProbe = Omit<Probe, 'route'> & { route: Probe['route'] | 'crm.guestTeam' };
function rows(value: unknown, key = 'id') {
  return (
    Array.isArray(value) &&
    value.every((item) => {
      const id = record(item)[key];
      return typeof id === 'string' && id.length > 0;
    })
  );
}

function timer(value: unknown) {
  if (value === null) return true;
  const entry = record(value);
  return (
    entry.endedAt === null &&
    ['id', 'taskId', 'projectId', 'startedAt'].every((key) => {
      const field = entry[key];
      return typeof field === 'string' && field.length > 0;
    })
  );
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Empty collections are legitimate for restricted users. Validate structure without
// persisting response data or treating visibility changes as status changes.
function validData(route: CiProbe['route'], value: unknown, fixture: RequestFixture, role: string) {
  if (Object.hasOwn(extraProjectReads, route)) return validExtraProjectRead(route, value, fixture.fixtureId);
  if (Object.hasOwn(crmReads, route)) return validCrmRead(route, value, fixture.email, role);
  if (Object.hasOwn(extraPulseReads, route)) return validExtraPulseRead(route, value, role);
  if (Object.hasOwn(extraWmsReads, route)) return validExtraWmsRead(route, value);
  if (Object.hasOwn(recordReads, route)) return validRecordRead(route, value, role, fixture.fixtureId);
  const data = record(value);
  if (route.startsWith('pulse.')) return validPulseRead(route, role, value);
  if (route.startsWith('ledger.')) return validLedgerRead(route, role, value, fixture.email, fixture.org);
  if (route.startsWith('wms.') && route !== 'wms.warehouse')
    return Array.isArray(value) && value.every((item) => Object.keys(record(item)).length > 0);
  if (
    route.startsWith('crm.') &&
    route !== 'crm.board' &&
    route !== 'crm.boards' &&
    route !== 'crm.guestTeam'
  )
    return Array.isArray(value);
  switch (route) {
    case 'crew.schedule':
      return (
        Array.isArray(data.sites) &&
        typeof record(data.site).id === 'string' &&
        Array.isArray(data.dates) &&
        data.dates.length === 7 &&
        typeof data.canPublish === 'boolean'
      );
    case 'crew.week':
      return (
        Array.isArray(data.rows) &&
        Array.isArray(data.sites) &&
        Array.isArray(data.weekDates) &&
        data.weekDates.length === 7 &&
        typeof data.readOnly === 'boolean'
      );
    case 'crew.person-panel':
      return record(data.subject).kind === 'employee' && Array.isArray(data.sections);
    case 'crew.agency-panel':
      return record(data.subject).kind === 'vendor' && Array.isArray(data.sections);
    case 'crew.notifications':
      return rows(data.items) && count(data.unread);

    case 'projects.me':
      return (
        record(data.user).email === fixture.email &&
        record(data.org).id === fixture.org &&
        typeof data.orgRole === 'string' &&
        count(data.unread) &&
        timer(data.runningTimer)
      );
    case 'projects.timer':
      return timer(value);
    case 'projects.unread':
      return count(data.count);
    case 'projects.notifications':
      return rows(data.items) && count(data.unread);
    case 'projects.search':
      return ['tasks', 'projects', 'programs', 'people', 'goals'].every((key) => rows(data[key]));
    case 'projects.recents':
      return rows(value, 'entityId');
    case 'crm.boards':
      return rows(value);
    default:
      return Object.hasOwn(projectReads, route) ? rows(value) : value !== null;
  }
}

type SessionChecks = {
  sessions: Set<string>;
  projectId?: string;
  boardId?: string;
  hiddenWarehouseId?: string;
};
async function probe(
  f: RequestFixture,
  c: CiProbe,
  route: Route,
  checks?: SessionChecks,
  approved?: { decision: HttpDecision; side: Side },
  baselineAbsent = false,
) {
  const headers = {
    cookie: f.cookie,
    origin: f.origin,
    'x-org-id': f.org,
    'content-type': 'application/json',
  };
  const request = (path: string, method: 'GET' | 'POST' = 'GET') =>
    httpStep(f.side, path === '/api/auth/get-session' ? 'session' : 'probe').request(f.origin + path, {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(60000),
      ...(method === 'POST'
        ? {
            body: JSON.stringify(
              route === guestTeam ? { name: 'T08 Guest Regression Team' } : { q: 'matrix-fixture' },
            ),
          }
        : {}),
    });
  // Authenticate each distinct session once per side
  // within this comparison to stay below the auth endpoint's 120 requests/minute limit.
  const identityKey = JSON.stringify([f.origin, f.cookie, f.org, f.email]);
  if (!checks?.sessions.has(identityKey)) {
    const auth = await request('/api/auth/get-session');
    const identity = record(await auth.json().catch(() => null));
    if (
      auth.status !== 200 ||
      record(identity.user).email !== f.email ||
      record(identity.session).activeOrganizationId !== f.org
    )
      throw httpStep(f.side, 'session').invalid('Session does not match the fixture', auth.status);

    checks?.sessions.add(identityKey);
  }

  const response = await request(f.path, route.method);
  const status = response.status;
  const csv = status === 200 && route.format === 'csv';
  const type = response.headers.get('content-type') ?? '';
  if (baselineAbsent) return { status, code: null, pass: await missingRouteAnswer(route.app, response) };
  const zip = status === 200 && route.format === 'zip';
  const jsonResponse = type.includes('application/json') && !csv && !zip;
  if (!jsonResponse && !csv && !zip) await response.body?.cancel();
  const body = jsonResponse ? await response.json().catch(() => null) : null;
  const checkHeader =
    csv && c.route === 'crew.people' && ['supervisor', 'northwind-supervisor'].includes(c.role);
  const headerOk = !checkHeader || (await supervisorHeader(response));
  if (csv && !checkHeader) await response.body?.cancel();
  const json = record(body);
  const rawCode = status === 200 ? undefined : (record(json.error).code ?? json.code);
  const code = typeof rawCode === 'string' && codePattern.test(rawCode) ? rawCode : null;
  const validPayload = () => {
    if (approved?.side === 'baseline') return approvedBaselineData(approved.decision, json.data);
    if (approved?.decision === 'T08-02' && !supervisorHistory(json.data, 'candidate')) return false;
    return validData(c.route, json.data, f, c.role);
  };
  const valid = zip
    ? await zipHeader(response)
    : csv
      ? /^text\/csv\b/i.test(type)
      : type.includes('application/json') &&
        Object.keys(json).length > 0 &&
        (status === 200
          ? !json.error &&
            json.ok !== false &&
            json.success !== false &&
            (route.app === 'portal'
              ? json.ok === true &&
                Array.isArray(json.results) &&
                (c.route !== 'portal.recent' || Array.isArray(json.suggested)) &&
                (json.failed === undefined || (Array.isArray(json.failed) && json.failed.length === 0))
              : Object.hasOwn(json, 'data') && validPayload())
          : Boolean(code || json.error || json.ok === false || json.success === false));
  const data = record(json.data);
  const detail =
    c.route === 'crew.time' ? record(data.person) : c.route === 'ledger.invoice' ? record(data.doc) : data;
  // The three board collections are addressed by parent ID, not detail responses.
  const collection = ['crm.groups', 'crm.columns', 'crm.items'].includes(c.route);
  const recordOk =
    Object.hasOwn(recordReads, c.route) ||
    Object.hasOwn(extraProjectReads, c.route) ||
    !f.fixtureId ||
    status !== 200 ||
    (collection
      ? Array.isArray(json.data) &&
        json.data.every(
          (row) => !Object.hasOwn(record(row), 'boardId') || record(row).boardId === f.fixtureId,
        )
      : c.route === 'crew.person-panel'
        ? // A panel answers no id: its Crew sections link to the page of the person that was asked for.
          Array.isArray(data.sections) &&
          data.sections.some((section) =>
            String(record(record(section).content).href).startsWith(`/people/${f.fixtureId}?`),
          )
        : detail.id === f.fixtureId);
  let projectOk = true;
  if (checks && status === 200 && c.route === 'projects.me') {
    projectOk = data.orgRole === (/^member[1-4]$/.test(c.role) ? 'member' : c.role);
  }
  if (checks && status === 200 && c.route === 'projects.projects' && ['owner', 'guest'].includes(c.role)) {
    projectOk =
      !!checks.projectId &&
      Array.isArray(json.data) &&
      json.data.some((item) => record(item).id === checks.projectId) === (c.role === 'owner');
  }
  // A forbidden detail must also stay out of that user's collection.
  // A paginated list need not contain every record the user can open.
  const excluded =
    c.route === 'crm.boards' && c.role === 'guest'
      ? checks?.boardId
      : c.route === 'wms.warehouses' && ['viewer', 'operator', 'client'].includes(c.role)
        ? checks?.hiddenWarehouseId
        : undefined;
  const listOk =
    status !== 200 ||
    !excluded ||
    (rows(json.data) && (json.data as unknown[]).every((item) => record(item).id !== excluded));
  const denialOk = status === 200 || (json.data == null && json.ok !== true && json.success !== true);
  const permissionOk =
    route !== guestTeam ||
    (c.expected === 402
      ? record(json.error).module === 'crm'
      : record(record(json.error).details).permission === guestTeam.permission);
  const roleOk =
    c.route !== 'crew.me' ||
    status !== 200 ||
    (typeof record(json.data).crewRole === 'string' &&
      (c.expectedCrewRole === undefined || record(json.data).crewRole === c.expectedCrewRole));
  return {
    status,
    code,
    pass:
      valid &&
      headerOk &&
      denialOk &&
      projectOk &&
      listOk &&
      permissionOk &&
      recordOk &&
      roleOk &&
      status === c.expected &&
      (!c.expectedCode || code === c.expectedCode),
  };
}

export function paired(manifest: Manifest, env: Env) {
  return compare(manifest, env, false);
}

// Only the fixed CI job can append the guest probe. No write inputs come from a manifest.
export function pairedCi(manifest: Manifest, env: Env, hiddenWarehouseId: string | undefined) {
  return compare(manifest, env, true, hiddenWarehouseId);
}

async function compare(manifest: Manifest, env: Env, ci: boolean, hiddenWarehouseId?: string) {
  check(env.CONFIG_MATRIX_ENVIRONMENT !== 'production', 'Production prohibited');
  const { baseline, candidate, cases } = manifest;
  check(
    [baseline, candidate].every(
      (t) => typeof t.revision === 'string' && /^[a-f0-9]{7,40}$/.test(t.revision),
    ) && baseline.revision !== candidate.revision,
    'Two distinct revisions required',
  );
  check(Array.isArray(cases) && cases.length, 'No cases');
  const ids = new Set<string>();
  const origins = new Set(Object.values(baseline.origins));
  check(!Object.values(candidate.origins).some((url) => origins.has(url)), 'Servers must be separate');
  // Check the entire manifest and all prerequisites before sending any credentials.
  const prepared: { c: CiProbe; route: Route; before: RequestFixture; after: RequestFixture }[] = cases.map(
    (c) => {
      check(
        typeof c.id === 'string' && label.test(c.id) && !ids.has(slug(c.id)),
        'Invalid or duplicate case',
      );
      ids.add(slug(c.id));
      check(
        typeof c.role === 'string' &&
          label.test(c.role) &&
          typeof c.route === 'string' &&
          Object.hasOwn(routes, c.route) &&
          RELEASE_SET.some((plan) => plan.id === c.plan),
        'Unknown route, role or plan',
      );
      check(
        [200, 402, 403, 404].includes(c.expected) &&
          (c.expectedCode === undefined ||
            (typeof c.expectedCode === 'string' && codePattern.test(c.expectedCode))) &&
          (c.expectedCrewRole === undefined ||
            (c.route === 'crew.me' &&
              c.expected === 200 &&
              typeof c.expectedCrewRole === 'string' &&
              label.test(c.expectedCrewRole))),
        'Invalid expectation',
      );
      const route: Route = routes[c.route];
      check(ci || route.format !== 'zip', 'Archive export requires the disposable CI fixture');
      check(
        ci || !Object.hasOwn(recordReads, c.route),
        'Record comparison requires the disposable CI fixture',
      );
      const before = prepare(baseline, 'baseline', c, route, env);
      const after = prepare(candidate, 'candidate', c, route, env);
      return { c, route, before, after };
    },
  );
  const guest = cases.find((c) => c.route === 'crm.board' && c.role === 'guest');
  if (ci && guest) {
    const plan = guest.plan;
    check(plan === 'C-63' || plan === 'V-crm' || plan === 'L-crm', 'Unexpected CRM plan');
    const c: CiProbe = {
      id: (plan === 'C-63' ? '' : plan[0].toLowerCase() + '.') + 'crm.team.guest',
      role: 'guest',
      plan,
      route: 'crm.guestTeam',
      expected: plan === 'C-63' ? 403 : 402,
      expectedCode:
        plan === 'C-63' ? 'FORBIDDEN' : plan === 'V-crm' ? 'plan.read_only' : 'entitlement.missing',
    };
    const before = prepare(baseline, 'baseline', c, guestTeam, env);
    const after = prepare(candidate, 'candidate', c, guestTeam, env);
    check(
      before.origin === 'http://127.0.0.1:3741' &&
        after.origin === 'http://127.0.0.1:3742' &&
        before.email === 'lucas@northwind-robotics.example' &&
        after.email === before.email,
      'Unexpected CRM guest fixture',
    );
    prepared.push({ c, route: guestTeam, before, after });
  }
  const project = prepared.find(({ c }) => c.route === 'projects.project' && c.role === 'owner');
  const board = prepared.find(({ c }) => c.route === 'crm.board' && c.role === 'guest');
  if (ci && prepared.some(({ c }) => c.route === 'wms.warehouses')) {
    check(
      hiddenWarehouseId &&
        prepared.some(
          ({ c, before, after }) =>
            c.route === 'wms.warehouse' &&
            c.role === 'admin' &&
            before.fixtureId === hiddenWarehouseId &&
            after.fixtureId === hiddenWarehouseId,
        ),
      'Missing hidden warehouse comparison',
    );
  }
  const sessionChecks = (side: 'before' | 'after'): SessionChecks => ({
    sessions: new Set<string>(),
    projectId: project?.[side].fixtureId,
    boardId: board?.[side].fixtureId,
    hiddenWarehouseId,
  });
  const baselineChecks = sessionChecks('before');
  const candidateChecks = sessionChecks('after');
  const results = [];
  for (const { c, route, before, after } of prepared) {
    // The CI copies are isolated. Keep the sequence on each server, with one request per side.
    const decision = ci ? approvedHttp(baseline.revision, c, route, before.email, after.email) : undefined;
    // The pinned T-10 checkout predates these routes. Verify its actual missing route answer
    // only on that checkout. The candidate must satisfy the normal role and plan checks.
    const baselineAbsent = ci && routeAbsentAtBaseline(baseline.revision, c, route, before.fixtureId);
    const planRead = ci && planReadSinceBaseline(baseline.revision, c, route);
    const expectedBefore: CiProbe = decision
      ? { ...c, expected: 200, expectedCode: undefined }
      : planRead
        ? { ...c, expected: 402, expectedCode: 'NOT_ENTITLED' }
        : c;
    const [a, b] = ci
      ? await Promise.all([
          probe(
            before,
            expectedBefore,
            route,
            baselineChecks,
            decision && { decision, side: 'baseline' },
            baselineAbsent,
          ),
          probe(after, c, route, candidateChecks, decision && { decision, side: 'candidate' }),
        ])
      : [await probe(before, c, route), await probe(after, c, route)];
    results.push({
      id: c.id,
      role: c.role,
      plan: c.plan,
      app: route.app,
      method: route.method ?? 'GET',
      route: route.path,
      permission: route.permission,
      expected: c.expected,
      expectedCrewRole: c.expectedCrewRole,
      expectedCode: c.expectedCode,
      ...(decision ? { decision, baselineExpected: expectedBefore.expected } : {}),
      ...(planRead ? { baselineExpected: 402, baselinePlanRefused: true } : {}),
      ...(baselineAbsent ? { baselineExpected: 404, baselineRouteAbsent: true } : {}),
      baseline: a,
      candidate: b,
      pass:
        a.pass &&
        b.pass &&
        (baselineAbsent
          ? a.status === 404 && b.status === c.expected && b.code === (c.expectedCode ?? null)
          : decision
            ? a.status === 200 &&
              a.code === null &&
              b.status === c.expected &&
              b.code === (c.expectedCode ?? null)
            : planRead || (a.status === b.status && a.code === b.code)),
    });
  }
  return {
    task: 'T-08',
    layer: 'paired local HTTP',
    baseline: baseline.revision,
    candidate: candidate.revision,
    pairs: results.length,
    failed: results.filter((r) => !r.pass).length,
    results,
  };
}

/**
 * T-08 local characterization. Fixtures, plans and cookies are provisioned outside
 * this process. Never follow redirects or accept a path or write body from a manifest.
 */
import { RELEASE_SET, type MatrixApp } from '../src/configurations';
import { reads } from './read-routes';

type Route = {
  app: MatrixApp;
  path: string;
  permission: string;
  format?: 'csv';
  method?: 'POST';
};
export const routes = {
  'crew.me': { app: 'crew', path: reads.crew, permission: 'membership' },
  'crew.people': { app: 'crew', path: '/api/v1/export/people.csv', permission: 'export:run', format: 'csv' },
  'crew.time': { app: 'crew', path: '/api/v1/time/person?person=:id', permission: 'crew:read | self:read' },
  'crm.board': { app: 'crm', path: '/api/v1/boards/:id', permission: 'board:read' },
  'crm.boards': { app: 'crm', path: reads.crm, permission: 'board:read' },
  'projects.projects': { app: 'projects', path: reads.projects, permission: 'core.org.read' },
  'projects.project': { app: 'projects', path: '/api/v1/projects/:id', permission: 'project:read' },
  'pulse.jobs': { app: 'pulse', path: reads.pulse, permission: 'pulse:read' },
  'pulse.job': { app: 'pulse', path: '/api/v1/jobs/:id', permission: 'pulse:read' },
  'ledger.invoices': { app: 'ledger', path: reads.ledger, permission: 'money:read' },
  'ledger.invoice': { app: 'ledger', path: '/api/v1/invoices/:id', permission: 'money:read' },
  'wms.users': { app: 'wms', path: '/api/users', permission: 'settings.users.view' },
  'wms.warehouses': {
    app: 'wms',
    path: '/api/warehouses',
    permission: 'settings.warehouse.view | inventory.inventory_by_location.view',
  },
  'wms.warehouse': {
    app: 'wms',
    path: '/api/warehouses/:id',
    permission: 'settings.warehouse.view | inventory.inventory_by_location.view',
  },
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
    path = path.replace(':id', id);
  }
  return { origin, cookie, email, org, path, fixtureId };
}

type RequestFixture = ReturnType<typeof prepare>;
function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

type CiProbe = Omit<Probe, 'route'> & { route: Probe['route'] | 'crm.guestTeam' };
async function probe(f: RequestFixture, c: CiProbe, route: Route) {
  const headers = {
    cookie: f.cookie,
    origin: f.origin,
    'x-org-id': f.org,
    'content-type': 'application/json',
  };
  const request = (path: string, method: 'GET' | 'POST' = 'GET') =>
    fetch(f.origin + path, {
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
  const auth = await request('/api/auth/get-session');
  const identity = record(await auth.json().catch(() => null));
  check(
    auth.status === 200 &&
      record(identity.user).email === f.email &&
      record(identity.session).activeOrganizationId === f.org,
    'Session does not match the fixture',
  );

  const response = await request(f.path, route.method);
  const status = response.status;
  const csv = status === 200 && route.format === 'csv';
  const type = response.headers.get('content-type') ?? '';
  const body = csv ? null : await response.json().catch(() => null);
  if (csv) await response.body?.cancel();
  const json = record(body);
  const rawCode = status === 200 ? undefined : (record(json.error).code ?? json.code);
  const code = typeof rawCode === 'string' && codePattern.test(rawCode) ? rawCode : null;
  const valid = csv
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
              (json.failed === undefined || (Array.isArray(json.failed) && json.failed.length === 0))
            : Object.hasOwn(json, 'data') && json.data !== null)
        : Boolean(code || json.error || json.ok === false || json.success === false));
  const data = record(json.data);
  const detail =
    c.route === 'crew.time' ? record(data.person) : c.route === 'ledger.invoice' ? record(data.doc) : data;
  const recordOk = !f.fixtureId || status !== 200 || detail.id === f.fixtureId;
  const permissionOk =
    route !== guestTeam || record(record(json.error).details).permission === guestTeam.permission;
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
export function pairedCi(manifest: Manifest, env: Env) {
  return compare(manifest, env, true);
}

async function compare(manifest: Manifest, env: Env, ci: boolean) {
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
      const before = prepare(baseline, 'baseline', c, route, env);
      const after = prepare(candidate, 'candidate', c, route, env);
      return { c, route, before, after };
    },
  );
  if (ci && cases.some((c) => c.route === 'crm.board' && c.role === 'guest')) {
    const c: CiProbe = {
      id: 'crm.team.guest',
      role: 'guest',
      plan: 'C-63',
      route: 'crm.guestTeam',
      expected: 403,
      expectedCode: 'FORBIDDEN',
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
  const results = [];
  for (const { c, route, before, after } of prepared) {
    const a = await probe(before, c, route);
    const b = await probe(after, c, route);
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
      baseline: a,
      candidate: b,
      pass: a.pass && b.pass && a.status === b.status && a.code === b.code,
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

// Exact T-10 observations for the disposable CI fixtures. T08-04 (Projects)
// has no paired HTTP exception. Its regular checks apply on both revisions.
export const decisions = [
  {
    id: 'T08-01',
    app: 'pulse',
    route: 'pulse.people',
    path: '/api/v1/people',
    permission: 'pulse:read',
    role: 'none',
    email: 'lucas@northwind-robotics.example',
    candidate: 403,
  },
  {
    id: 'T08-02',
    app: 'pulse',
    route: 'pulse.import-history',
    path: '/api/v1/import',
    permission: 'pulse:read',
    role: 'supervisor',
    email: 'hannah@northwind-robotics.example',
    candidate: 200,
  },
  {
    id: 'T08-03',
    app: 'wms',
    route: 'wms.list-picker-customers',
    path: '/api/pickers/customers',
    permission: 'settings.customers.view',
    role: 'client',
    email: 'warehouse-client@example.test',
    candidate: 403,
  },
] as const;
export type HttpDecision = (typeof decisions)[number]['id'];

export function approvedHttp(
  revision: string,
  probe: { id: string; role: string; plan: string; route: string; expected: number; expectedCode?: string },
  route: { app: string; path: string; permission: string; method?: string },
  beforeEmail: string,
  afterEmail: string,
): HttpDecision | undefined {
  if (revision !== 'b1093c0fbf4731b1dcad539c50e1f2ad026d983b' || route.method !== undefined) return;
  return decisions.find(
    (d) =>
      route.app === d.app &&
      route.path === d.path &&
      route.permission === d.permission &&
      probe.route === d.route &&
      probe.role === d.role &&
      (probe.plan === 'C-63' || probe.plan === 'V-' + d.app) &&
      probe.id === (probe.plan === 'C-63' ? '' : 'v.') + d.route + '.' + d.role &&
      probe.expected === d.candidate &&
      probe.expectedCode === (d.candidate === 403 ? 'FORBIDDEN' : undefined) &&
      beforeEmail === d.email &&
      afterEmail === d.email,
  )?.id;
}

// Routes added after the pinned T-10 revision. That checkout has no handler for them, so its
// answer is the one of `missingRouteAnswer`. The candidate still has to meet the role and plan expectation.
export const absentAtBaseline = [
  {
    app: 'crm',
    route: 'crm.account-panel',
    path: '/api/v1/crm/accounts/:id/panel',
    permission: 'item:read',
    fixture: undefined,
    added: '#605',
  },
  {
    app: 'projects',
    route: 'projects.production',
    path: '/api/v1/programs/:id/production',
    permission: 'project:read',
    fixture: 'DUDE',
    added: '#385',
  },
  {
    app: 'crew',
    route: 'crew.everything',
    path: '/api/v1/export/everything.zip',
    permission: 'export:run',
    fixture: undefined,
    added: '#480',
  },
  {
    app: 'crew',
    route: 'crew.person-panel',
    path: '/api/v1/people/:id/panel',
    permission: 'crew:read',
    fixture: undefined,
    added: '#562',
  },
  {
    app: 'crew',
    route: 'crew.agency-panel',
    path: '/api/v1/agencies/:id/panel',
    permission: 'person:manage',
    fixture: undefined,
    added: '#562',
  },
  {
    app: 'projects',
    route: 'projects.program-work-orders',
    path: '/api/v1/programs/:id/work-orders',
    permission: 'project:read',
    fixture: undefined,
    added: '#440',
  },
  {
    app: 'projects',
    route: 'projects.program-work-order',
    path: '/api/v1/programs/:id/work-orders/:id',
    permission: 'project:read',
    fixture: undefined,
    added: '#440',
  },
  {
    app: 'projects',
    route: 'projects.program-lines',
    path: '/api/v1/programs/:id/lines',
    permission: 'project:read',
    fixture: undefined,
    added: '#441',
  },
  {
    app: 'projects',
    route: 'projects.program-plan',
    path: '/api/v1/programs/:id/plan?from=2026-01-05&to=2026-01-06',
    permission: 'project:read',
    fixture: undefined,
    added: '#441',
  },
  {
    app: 'projects',
    route: 'projects.export-zip',
    path: '/api/v1/export/everything.zip',
    permission: 'workspace:manage',
    fixture: undefined,
    added: '#494',
  },
  {
    app: 'pulse',
    route: 'pulse.client-panel',
    path: '/api/v1/clients/:id/panel',
    permission: 'money:read',
    fixture: undefined,
    added: '#589',
  },
  {
    app: 'projects',
    route: 'projects.customer-panel',
    path: '/api/v1/customers/:id/panel',
    permission: 'core.org.read',
    fixture: undefined,
    added: '#492',
  },
  {
    app: 'ledger',
    route: 'ledger.customer-panel',
    path: '/api/v1/customers/:id/panel',
    permission: 'money:read',
    fixture: undefined,
    added: '#574',
  },
  {
    app: 'ledger',
    route: 'ledger.vendor-panel',
    path: '/api/v1/vendors/:id/panel',
    permission: 'ap:read',
    fixture: undefined,
    added: '#574',
  },
  {
    app: 'projects',
    route: 'projects.project-panel',
    path: '/api/v1/projects/:id/panel',
    permission: 'project:read',
    fixture: undefined,
    added: '#499',
  },
] as const;

/**
 * How the pinned checkout answers a route it does not have: the CRM has a catch-all handler that
 * says so in JSON, every other app here sends the Next missing page. A CRM 404 about a record has
 * another message, so a route that does exist there never passes for a missing one.
 */
export async function missingRouteAnswer(app: string, response: Response): Promise<boolean> {
  const type = response.headers.get('content-type') ?? '';
  if (app !== 'crm') {
    await response.body?.cancel();
    return response.status === 404 && /^text\/html(?:;|$)/i.test(type);
  }
  const body: unknown = await response.json().catch(() => null);
  const error = row(body) && body.ok === false && row(body.error) ? body.error : null;
  return (
    response.status === 404 &&
    /^application\/json(?:;|$)/i.test(type) &&
    error?.code === 'NOT_FOUND' &&
    error.message === 'No such API endpoint'
  );
}

export function routeAbsentAtBaseline(
  revision: string,
  probe: { route: string },
  route: { app: string; path: string; permission: string; method?: string },
  fixtureId?: string,
) {
  if (revision !== 'b1093c0fbf4731b1dcad539c50e1f2ad026d983b' || route.method !== undefined) return false;
  return absentAtBaseline.some(
    (r) =>
      route.app === r.app &&
      route.path === r.path &&
      route.permission === r.permission &&
      probe.route === r.route &&
      (r.fixture === undefined || fixtureId === r.fixture),
  );
}

// Reads that the pinned revision refused on a view only plan and that count as a read since. In
// that one plan state the baseline must still answer 402, and the candidate must answer as it does
// on the full plan.
export const planReadsSinceBaseline = [
  {
    app: 'projects',
    route: 'projects.program-report',
    path: '/api/v1/programs/:id/report?format=csv',
    permission: 'project:read',
    // F-156: a Program download is a read.
    added: '#576',
  },
] as const;

export function planReadSinceBaseline(
  revision: string,
  probe: { route: string; plan: string },
  route: { app: string; path: string; permission: string; method?: string },
) {
  if (revision !== 'b1093c0fbf4731b1dcad539c50e1f2ad026d983b' || route.method !== undefined) return false;
  return planReadsSinceBaseline.some(
    (r) =>
      probe.plan === 'V-' + r.app &&
      probe.route === r.route &&
      route.app === r.app &&
      route.path === r.path &&
      route.permission === r.permission,
  );
}

const floor = ['production', 'indirect_time', 'time_punches', 'materials'];
const legacy = [
  ...floor,
  'clients',
  'job_types',
  'jobs',
  'job_plans',
  'labor_rates',
  'paid_hours',
  'items',
  'costs',
  'revenue',
  'services',
  'services_done',
  'target_pace',
  'goals',
];
const row = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

// Both revisions already restrict individual batches. Only the summary cards changed.
export function supervisorHistory(data: unknown, side: 'baseline' | 'candidate') {
  if (!row(data) || !Array.isArray(data.batches) || !Array.isArray(data.streams)) return false;
  const expected = side === 'baseline' ? legacy : floor;
  const actual = new Set<string>();
  for (const item of data.streams) {
    if (
      !row(item) ||
      !text(item.stream) ||
      !expected.includes(item.stream) ||
      actual.has(item.stream) ||
      typeof item.rows !== 'number' ||
      !Number.isSafeInteger(item.rows) ||
      item.rows < 0
    )
      return false;
    actual.add(item.stream);
  }
  return (
    actual.size === expected.length &&
    data.batches.every((b: unknown) => row(b) && text(b.id) && text(b.stream) && floor.includes(b.stream))
  );
}

export function approvedBaselineData(decision: HttpDecision, data: unknown) {
  switch (decision) {
    case 'T08-01':
      return (
        Array.isArray(data) &&
        data.length > 0 &&
        data.every((p: unknown) => row(p) && text(p.id) && text(p.email) && text(p.orgRole))
      );
    case 'T08-02':
      return supervisorHistory(data, 'baseline');
    case 'T08-03':
      return (
        Array.isArray(data) &&
        data.every(
          (p: unknown) =>
            row(p) &&
            text(p.id) &&
            typeof p.label === 'string' &&
            (p.sublabel === null || typeof p.sublabel === 'string'),
        )
      );
  }
}

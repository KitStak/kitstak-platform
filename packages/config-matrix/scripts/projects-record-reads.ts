import type { Read } from './ci-paired';

const read = (path: string, permission = 'core.org.read') =>
  ({ app: 'projects', path: '/api/v1/' + path, permission }) as const;
const program = (suffix: string) => read('programs/:id/' + suffix, 'project:read');
const month = '?month=2026-01';
const range = '?from=2026-01-05&to=2026-01-06';

// Missing records exercise the lookup boundary only. No program sweeps, file
// downloads, cycle rollover or triage wake-ups are scheduled by these reads.
const missing = {
  'projects.cycle': read('cycles/:id'),
  'projects.customer-panel': read('customers/:id/panel'),
  'projects.cycles': read('projects/:id/cycles', 'project:read'),
  'projects.triage': read('projects/:id/triage', 'project:read'),
  // Bridge scope: projects.crm.deals.
  'projects.integration-record': read('integrations/record?type=crm_item&id=:id'),
  'projects.program-report': program('report?format=csv'),
  // Bridge scope: projects.inventory.availability.
  'projects.variant-kit': read('programs/:id/variants/:id/kit', 'project:read'),
  'projects.build': read('builds/:id'),
  'projects.build-links': read('builds/:id/links'),
  'projects.build-shortages': read('builds/:id/shortages'),
  'projects.draft': read('programs/drafts/:id'),
  'projects.rule-runs': read('automations/:id/runs'),
  'projects.submissions': read('forms/:id/submissions'),
  'projects.check-ins': read('goals/:id/check-ins'),
  'projects.program-activity': program('activity'),
  'projects.program-attributes': program('attributes'),
  'projects.program-builds': program('builds'),
  'projects.program-close': program('close' + month),
  'projects.program-lines': program('lines'),
  'projects.program-linked-work': program('linked-work' + month),
  'projects.program-links': program('links'),
  'projects.program-one-time': program('one-time' + month),
  'projects.program-other-prices': program('other-prices'),
  'projects.program-output': program('output?date=2026-01-05'),
  'projects.program-plan': program('plan' + range),
  'projects.program-capacity': program('planner-capacity' + range),
  'projects.program-price-card': program('price-card'),
  'projects.program-pulse': program('pulse'),
  'projects.program-range': program('range' + range),
  'projects.program-runs': program('runs' + range),
  'projects.program-schedules': program('schedules'),
  'projects.program-statement': program('statement' + month),
  'projects.program-summary': program('summary' + month),
  'projects.program-variants': program('variants'),
  'projects.program-work-orders': program('work-orders'),
  'projects.program-work-order': read('programs/:id/work-orders/:id', 'project:read'),
} as const;

const taskReads = {
  'projects.task': read('tasks/:id'),
  'projects.task-activity': read('tasks/:id/activity'),
  'projects.task-attachments': read('tasks/:id/attachments'),
  'projects.task-comments': read('tasks/:id/comments'),
  'projects.task-time': read('tasks/:id/time'),
} as const;

export const projectsRecordReads = {
  ...taskReads,
  'projects.record-links': read('projects/:id/record-links', 'project:read'),
  'projects.record-links-uuid': read('projects/:id/record-links', 'project:read'),
  'projects.trash': read('projects/:id/trash', 'task:delete'),
  'projects.integration-status': read('integrations/status'),
  'projects.linked-work': read('links?type=crm_item&id=:id'),
  // Project scope: project:read.
  'projects.report': read('reports?weeks=4&project=:id'),
  // Bridge scope: projects.crew.time_off.
  'projects.time-off': read('time-off' + range + '&users=:id'),
  // Bridge scope: projects.crm.deals + projects.inventory.availability.
  'projects.customer-pulse': read('integrations/customer-pulse'),
  // Bridge scope: projects.crm.deals.
  'projects.integration-search': read('integrations/search?type=crm_item&q=demo'),
  'projects.program-dashboard': read('programs/dashboard'),
  'projects.program-prefill': read('programs/prefill'),
  // Bridge scope: pulse.workspace.read.
  'projects.program-pulse-jobs': read('programs/pulse-jobs?purpose=related&q=demo'),
  // Bridge scope: projects.crm.deals + projects.inventory.availability.
  'projects.customer-360': read('projects/:id/customer-360', 'project:read'),
  // Bridge scope: projects.pulse.profit.
  'projects.pulse-profit': read('projects/:id/pulse-profit', 'project:read'),
  // Bridge scope: projects.crm.deals + projects.pulse.profit, each checked per person on the server.
  'projects.project-panel': read('projects/:id/panel', 'project:read'),
  'projects.production': program('production'),
  // Owners and admins only. The paired check reads the ZIP signature, never the records.
  'projects.export-zip': {
    app: 'projects',
    path: '/api/v1/export/everything.zip',
    permission: 'workspace:manage',
    format: 'zip',
  },
  ...missing,
  'projects.programs': read('programs'),
  'projects.today': read('programs/today?date=2026-01-05'),
  'projects.program': read('programs/:id', 'project:read'),
} as const;

export function projectsRecordChecks(role: string): Read[] {
  const visible = role === 'guest' ? 404 : 200;
  return [
    ...(Object.keys(taskReads) as (keyof typeof taskReads)[]).map((route): Read => [
      route,
      visible,
      'taskId',
    ]),
    ['projects.record-links', visible, 'projectKey'],
    ['projects.record-links-uuid', 404, 'projectId'],
    ['projects.trash', role === 'viewer' ? 403 : visible, 'projectId'],
    ['projects.integration-status', 200],
    ['projects.linked-work', 200, 'missingRecordId'],
    ['projects.report', visible, 'projectId'],
    ['projects.time-off', 200, 'missingRecordId'],
    ['projects.customer-pulse', 200],
    ['projects.integration-search', 200],
    ['projects.production', visible, 'programKey'],
    ['projects.program-dashboard', 200],
    ['projects.program-prefill', 200],
    ['projects.program-pulse-jobs', 200],
    ['projects.customer-360', visible, 'projectId'],
    ['projects.pulse-profit', visible, 'projectId'],
    ['projects.project-panel', visible, 'projectId'],
    ['projects.export-zip', role === 'owner' || role === 'admin' ? 200 : 403],
    ...(Object.keys(missing) as (keyof typeof missing)[]).map((route): Read => [
      route,
      404,
      'missingRecordId',
    ]),
    // Disposable CI clones only. These GETs can schedule the local program
    // sweep (builds, charges and in-app notifications), so run them last.
    ['projects.programs', 200],
    ['projects.today', 200],
    ['projects.program', 404, 'missingRecordId'],
  ];
}

type Row = Record<string, unknown>;
const object = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
const rows = (value: unknown, check: (item: Row) => boolean) =>
  Array.isArray(value) && value.every((item) => object(item) && text(item.id) && check(item));

const integrations = (data: unknown) =>
  object(data) && typeof data.crm === 'boolean' && typeof data.wms === 'boolean';
const builds = (data: unknown): data is Row =>
  object(data) && Number.isInteger(data.builds) && Number.isInteger(data.done);
const job = (item: Row) => text(item.name) && text(item.number) && text(item.status);
// In Northwind, Liam and Hannah are Pulse supervisors without money access.
// Lucas (guest) has no Pulse access. The other five accounts can see money.
const hidesPulseMoney = (role: string) => role === 'member2' || role === 'member3';
const hiddenMoney = (item: Row) =>
  item.revenueCents === null &&
  item.costCents === null &&
  item.profitCents === null &&
  item.marginBp === null;
const programName = (item: unknown): item is Row => object(item) && text(item.key) && text(item.name);
const programMoney = (item: Row) => {
  const month = item.month;
  return (
    typeof item.moneyHidden === 'boolean' &&
    object(month) &&
    ['revenueCents', 'forecastCents', 'targetCents'].every(
      (key) => month[key] === null || (!item.moneyHidden && text(month[key])),
    )
  );
};

export function validProjectsRecordRead(route: string, data: unknown, role: string, id?: string): boolean {
  if (route === 'projects.integration-status')
    return (
      object(data) &&
      typeof data.crm === 'boolean' &&
      typeof data.wms === 'boolean' &&
      object(data.readOnly) &&
      typeof data.readOnly.crm === 'boolean' &&
      typeof data.readOnly.wms === 'boolean' &&
      Array.isArray(data.targetTypes) &&
      data.targetTypes.every(text) &&
      data.targetTypes.includes('core_customer')
    );
  switch (route) {
    case 'projects.programs':
      return rows(data, (item) => programName(item) && builds(item.today) && programMoney(item));
    case 'projects.today':
      return (
        object(data) &&
        data.date === '2026-01-05' &&
        builds(data.totals) &&
        Array.isArray(data.programs) &&
        data.programs.every(
          (item) => programName(item) && typeof item.moneyHidden === 'boolean' && Array.isArray(item.runs),
        )
      );
    case 'projects.program-dashboard':
      return (
        object(data) &&
        builds(data.today) &&
        Number.isInteger(data.today.programs) &&
        programMoney(data) &&
        Array.isArray(data.atRisk) &&
        data.atRisk.every((item) => programName(item) && text(item.reason))
      );
    case 'projects.program-prefill':
      return (
        object(data) &&
        object(data.start) &&
        data.start.mode === 'scratch' &&
        object(data.basics) &&
        data.basics.name === '' &&
        data.basics.key === '' &&
        text(data.basics.ownerId) &&
        text(data.basics.timezone)
      );
    case 'projects.program-pulse-jobs':
      return (
        object(data) &&
        (role === 'guest'
          ? data.available === false && data.reason === 'no_access' && !('jobs' in data)
          : data.available === true && rows(data.jobs, job))
      );
    case 'projects.customer-pulse':
      return (
        object(data) &&
        integrations(data.available) &&
        object(data.sources) &&
        typeof data.sources.deals === 'boolean' &&
        typeof data.sources.warehouse === 'boolean' &&
        Array.isArray(data.mismatches) &&
        Array.isArray(data.rows) &&
        data.rows.every(
          (item) =>
            object(item) && text(item.key) && text(item.customerName) && rows(item.projects, programName),
        )
      );
    case 'projects.integration-search':
      return rows(
        data,
        (item) =>
          item.type === 'crm_item' &&
          text(item.title) &&
          text(item.url) &&
          object(item.meta) &&
          text(item.meta.boardId),
      );
  }
  if (!id) return false;
  if (route === 'projects.time-off') return object(data) && data.available === true && empty(data.days);
  if (route === 'projects.linked-work')
    return (
      object(data) &&
      object(data.target) &&
      data.target.id === id &&
      data.target.type === 'crm_item' &&
      empty(data.projects) &&
      empty(data.tasks)
    );
  if (role === 'guest') return false;
  switch (route) {
    case 'projects.production':
      return (
        object(data) &&
        data.key === id &&
        text(data.unit) &&
        text(data.today) &&
        typeof data.held === 'boolean' &&
        Number.isFinite(data.planned) &&
        Number.isFinite(data.built) &&
        Array.isArray(data.schedule) &&
        data.schedule.length === 14 &&
        data.schedule.every(
          (day) =>
            object(day) &&
            text(day.day) &&
            typeof day.working === 'boolean' &&
            Number.isFinite(day.remaining) &&
            Array.isArray(day.orders),
        ) &&
        data.schedule[0].day === data.today &&
        Array.isArray(data.days) &&
        data.days.length === 7 &&
        data.days.every((day) => object(day) && text(day.day) && Number.isFinite(day.units))
      );
    case 'projects.report':
      return (
        object(data) &&
        object(data.scope) &&
        data.scope.kind === 'project' &&
        data.scope.projectId === id &&
        programName(data.scope) &&
        object(data.totals) &&
        Number.isInteger(data.totals.total) &&
        Number.isInteger(data.totals.open) &&
        Number.isInteger(data.totals.done) &&
        Array.isArray(data.weeks) &&
        Array.isArray(data.people)
      );
    case 'projects.customer-360':
      return (
        object(data) &&
        integrations(data.available) &&
        integrations(data.readOnly) &&
        typeof data.crmReady === 'boolean' &&
        object(data.urls) &&
        text(data.urls.crm) &&
        text(data.urls.wms) &&
        (data.customer === null ||
          (object(data.customer) && text(data.customer.id) && text(data.customer.name))) &&
        (data.crm === null ||
          (object(data.crm) && Array.isArray(data.crm.deals) && Array.isArray(data.crm.contacts))) &&
        (data.wms === null || object(data.wms))
      );
    case 'projects.project-panel':
      return (
        object(data) &&
        object(data.subject) &&
        data.subject.kind === 'project' &&
        text(data.subject.name) &&
        Array.isArray(data.sections)
      );
    case 'projects.pulse-profit':
      return (
        object(data) &&
        data.moneyHidden === hidesPulseMoney(role) &&
        typeof data.canLog === 'boolean' &&
        typeof data.canManageJobs === 'boolean' &&
        data.available === true &&
        data.reason === null &&
        data.projectId === id &&
        object(data.totals) &&
        (!data.moneyHidden || hiddenMoney(data.totals)) &&
        rows(data.jobs, (item) => job(item) && (!data.moneyHidden || hiddenMoney(item)))
      );
    case 'projects.task':
      return (
        object(data) &&
        data.id === id &&
        data.kind === 'task' &&
        data.parentTaskId === null &&
        data.parent === null &&
        text(data.projectId) &&
        text(data.key) &&
        text(data.title) &&
        object(data.capabilities) &&
        data.capabilities['project:read'] === true &&
        data.capabilities['task:delete'] === (role !== 'viewer') &&
        rows(data.subtasks, (item) => item.parentTaskId === id && item.projectId === data.projectId) &&
        Array.isArray(data.watcherIds) &&
        data.watcherIds.every(text) &&
        (data.runningTimer === null || (object(data.runningTimer) && data.runningTimer.taskId === id))
      );
    case 'projects.task-activity':
      // A child's creation also appears in its parent's activity stream.
      return (
        object(data) &&
        (data.nextCursor === null || text(data.nextCursor)) &&
        rows(
          data.items,
          (item) =>
            text(item.verb) &&
            (item.taskId === id ||
              (item.verb === 'task.created' && object(item.after) && item.after.parentTaskId === id)),
        )
      );
    case 'projects.task-attachments':
      return rows(data, (item) => item.taskId === id && text(item.name) && text(item.contentType));
    case 'projects.task-comments':
      return rows(
        data,
        (item) => item.taskId === id && typeof item.body === 'string' && Array.isArray(item.attachments),
      );
    case 'projects.task-time':
      return rows(
        data,
        (item) =>
          item.taskId === id &&
          text(item.userId) &&
          text(item.startedAt) &&
          (item.endedAt === null || text(item.endedAt)),
      );
    case 'projects.record-links':
      return (
        object(data) &&
        rows(data.links, (item) => text(item.linkId) && text(item.type) && text(item.source)) &&
        Array.isArray(data.programs) &&
        data.programs.every(
          (item) => object(item) && text(item.key) && text(item.name) && typeof item.units === 'string',
        )
      );
    case 'projects.trash':
      return (
        role !== 'viewer' && rows(data, (item) => text(item.key) && text(item.title) && text(item.deletedAt))
      );
    default:
      return false;
  }
}

// Synthetic successful bodies for the paired protocol tests. Denials are
// constructed separately so a missing record never gets a sample success.
export function mockProjectsRecord(route: string, role: string, id?: string): unknown {
  if (route === 'projects.production') {
    const day = (offset: number) => new Date(Date.UTC(2026, 0, 7 + offset)).toISOString().slice(0, 10);
    return {
      key: id,
      unit: 'kits',
      today: day(0),
      held: false,
      planned: 200,
      built: 50,
      schedule: Array.from({ length: 14 }, (_, i) => ({
        day: day(i),
        working: true,
        remaining: 0,
        orders: [],
      })),
      days: Array.from({ length: 7 }, (_, i) => ({ day: day(i - 6), units: 0 })),
    };
  }
  const entry = { id: 'entry', taskId: id };
  const available = { crm: true, wms: false };
  const today = { builds: 0, done: 0, programs: 0 };
  const month = { revenueCents: null, forecastCents: null, targetCents: null };
  switch (route) {
    case 'projects.time-off':
      return { available: true, days: [] };
    case 'projects.programs':
      return [{ id: 'program', key: 'OPS', name: 'Operations', today, month, moneyHidden: true }];
    case 'projects.today':
      return { date: '2026-01-05', programs: [], totals: today };
    case 'projects.program-dashboard':
      return { today, month, moneyHidden: true, atRisk: [] };
    case 'projects.program-prefill':
      return { start: { mode: 'scratch' }, basics: { name: '', key: '', ownerId: 'owner', timezone: 'UTC' } };
    case 'projects.program-pulse-jobs':
      return role === 'guest' ? { available: false, reason: 'no_access' } : { available: true, jobs: [] };
    case 'projects.customer-pulse':
      return { available, sources: { deals: true, warehouse: false }, rows: [], mismatches: [] };
    case 'projects.integration-search':
      return [{ id: 'item', type: 'crm_item', title: 'Example', url: '/crm', meta: { boardId: 'board' } }];
    case 'projects.report':
      return {
        scope: { kind: 'project', projectId: id, key: 'OPS', name: 'Operations' },
        totals: { total: 0, open: 0, done: 0 },
        weeks: [],
        people: [],
      };
    case 'projects.customer-360':
      return {
        available,
        readOnly: { crm: false, wms: false },
        crmReady: true,
        urls: { crm: '/crm', wms: '/wms' },
        customer: null,
        crm: null,
        wms: null,
      };
    case 'projects.project-panel':
      return {
        subject: { kind: 'project', name: 'Demo', code: 'DEMO', status: 'In progress' },
        sections: [],
      };
    case 'projects.pulse-profit':
      return {
        available: true,
        reason: null,
        moneyHidden: hidesPulseMoney(role),
        canLog: false,
        canManageJobs: false,
        projectId: id,
        totals: { revenueCents: null, costCents: null, profitCents: null, marginBp: null },
        jobs: [],
      };
    case 'projects.integration-status':
      return {
        crm: true,
        wms: false,
        readOnly: { crm: false, wms: false },
        targetTypes: ['core_customer', 'crm_item', 'crm_account'],
      };
    case 'projects.linked-work':
      return { target: { id, type: 'crm_item' }, projects: [], tasks: [] };
    case 'projects.task':
      return {
        id,
        kind: 'task',
        parentTaskId: null,
        parent: null,
        projectId: 'project',
        key: 'OPS-1',
        title: 'Task',
        capabilities: { 'project:read': true, 'task:delete': role !== 'viewer' },
        subtasks: [],
        watcherIds: [],
        runningTimer: null,
      };
    case 'projects.task-activity':
      return { items: [{ ...entry, verb: 'task.created' }], nextCursor: null };
    case 'projects.task-attachments':
      return [{ ...entry, name: 'fixture.txt', contentType: 'text/plain' }];
    case 'projects.task-comments':
      return [{ ...entry, body: 'Example', attachments: [] }];
    case 'projects.task-time':
      return [{ ...entry, userId: 'user', startedAt: '2026-01-05T12:00:00Z', endedAt: null }];
    case 'projects.record-links':
      return {
        links: [{ id: 'item', linkId: 'link', type: 'crm_item', source: 'record_links' }],
        programs: [],
      };
    case 'projects.trash':
      return [{ id: 'removed', key: 'OPS-2', title: 'Task', deletedAt: '2026-01-05T12:00:00Z' }];
    default:
      throw Error('Unexpected Projects success');
  }
}

import type { Read } from './ci-paired';

const read = (path: string, permission = 'core.org.read') =>
  ({ app: 'projects', path: '/api/v1/' + path, permission }) as const;
const program = (suffix: string) => read('programs/:id/' + suffix, 'project:read');
const month = '?month=2026-01';
const range = '?from=2026-01-05&to=2026-01-06';

// Missing records exercise the lookup boundary only. No program sweeps, file
// downloads, cycle rollover or triage wake-ups are scheduled by these reads.
const missing = {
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
  'projects.program-linked-work': program('linked-work' + month),
  'projects.program-links': program('links'),
  'projects.program-one-time': program('one-time' + month),
  'projects.program-other-prices': program('other-prices'),
  'projects.program-output': program('output?date=2026-01-05'),
  'projects.program-capacity': program('planner-capacity' + range),
  'projects.program-price-card': program('price-card'),
  'projects.program-pulse': program('pulse'),
  'projects.program-range': program('range' + range),
  'projects.program-runs': program('runs' + range),
  'projects.program-schedules': program('schedules'),
  'projects.program-statement': program('statement' + month),
  'projects.program-summary': program('summary' + month),
  'projects.program-variants': program('variants'),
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
  ...missing,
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
    ...(Object.keys(missing) as (keyof typeof missing)[]).map((route): Read => [
      route,
      404,
      'missingRecordId',
    ]),
  ];
}

type Row = Record<string, unknown>;
const object = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
const rows = (value: unknown, check: (item: Row) => boolean) =>
  Array.isArray(value) && value.every((item) => object(item) && text(item.id) && check(item));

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
  if (!id) return false;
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
  const entry = { id: 'entry', taskId: id };
  switch (route) {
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

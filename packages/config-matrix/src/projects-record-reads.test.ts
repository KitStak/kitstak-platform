import { expect, it } from 'vitest';
import {
  mockProjectsRecord,
  projectsRecordChecks,
  projectsRecordReads,
  validProjectsRecordRead,
} from '../scripts/projects-record-reads';

const ids = new Map([
  ['projectId', '00000000-0000-4000-8000-000000000011'],
  ['programKey', 'DUDE'],
  ['projectKey', 'FRA'],
  ['taskId', 'task'],
  ['missingRecordId', 'missing'],
]);
const roles = ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest'];

it.each(roles)('checks all Projects record routes for %s', (role) => {
  const cases = projectsRecordChecks(role);
  expect(cases).toHaveLength(60);
  expect(cases.filter(([route]) => route.startsWith('projects.record-links'))).toEqual([
    ['projects.record-links', role === 'guest' ? 404 : 200, 'projectKey'],
    ['projects.record-links-uuid', 404, 'projectId'],
  ]);
  const paths = new Set<string>();
  for (const [route, status, key] of cases) {
    const { path } = projectsRecordReads[route as keyof typeof projectsRecordReads];
    paths.add(path);
    const id = key ? ids.get(key) : undefined;
    expect(path.includes(':id')).toBe(!!id);
    const fixture =
      route === 'projects.production'
        ? 'programKey'
        : route === 'projects.cycles' || route === 'projects.triage'
          ? 'missingRecordId'
          : route === 'projects.report'
            ? 'projectId'
            : route === 'projects.record-links'
              ? 'projectKey'
              : path.startsWith('/api/v1/tasks/')
                ? 'taskId'
                : path.startsWith('/api/v1/projects/')
                  ? 'projectId'
                  : path.includes(':id')
                    ? 'missingRecordId'
                    : undefined;
    expect(key).toBe(fixture);
    if (route === 'projects.export-zip') {
      // The export is a ZIP for owners and admins only. It has no JSON body to validate.
      expect(status, route).toBe(role === 'owner' || role === 'admin' ? 200 : 403);
      expect(projectsRecordReads[route]).toMatchObject({ permission: 'workspace:manage', format: 'zip' });
      expect(validProjectsRecordRead(route, {}, role)).toBe(false);
      continue;
    }
    const absent =
      route === 'projects.record-links-uuid' ||
      (fixture === 'missingRecordId' && route !== 'projects.time-off' && route !== 'projects.linked-work');
    const hidden =
      role === 'guest' &&
      (fixture === 'programKey' ||
        fixture === 'taskId' ||
        fixture === 'projectId' ||
        fixture === 'projectKey');
    const forbidden = role === 'viewer' && path.endsWith('/trash');
    expect(status, route).toBe(absent || hidden ? 404 : forbidden ? 403 : 200);
    expect(validProjectsRecordRead(route, {}, role, id)).toBe(false);
    expect(validProjectsRecordRead(route, [{}], role, id)).toBe(false);
    if (absent) {
      expect(validProjectsRecordRead(route, [], role, id)).toBe(false);
      continue;
    }
    const data = mockProjectsRecord(route, role, id);
    expect(validProjectsRecordRead(route, data, role, id), route).toBe(status === 200);
    if (id) expect(validProjectsRecordRead(route, data, role)).toBe(false);
    if (
      fixture === 'programKey' ||
      fixture === 'taskId' ||
      route === 'projects.linked-work' ||
      route === 'projects.report' ||
      route === 'projects.pulse-profit'
    )
      expect(validProjectsRecordRead(route, data, role, 'different'), route).toBe(false);
  }
  expect(paths.size).toBe(59);
  expect(cases.slice(-3).map(([route]) => route)).toEqual([
    'projects.programs',
    'projects.today',
    'projects.program',
  ]);
  expect(cases.filter(([, status]) => status === 200)).toHaveLength(
    role === 'guest' ? 10 : role === 'viewer' ? 20 : role === 'owner' || role === 'admin' ? 22 : 21,
  );
});

it('accepts child creation on the parent timeline and rejects unrelated activity', () => {
  const entry = { id: 'event', taskId: 'child', verb: 'task.created', after: { parentTaskId: 'task' } };
  const valid = (event: unknown) =>
    validProjectsRecordRead('projects.task-activity', { items: [event], nextCursor: null }, 'admin', 'task');
  expect(valid(entry)).toBe(true);
  expect(valid({ ...entry, verb: 'task.updated' })).toBe(false);
  expect(valid({ ...entry, after: { parentTaskId: 'other' } })).toBe(false);
});

it('rejects an unexpected linked record and a mismatched task capability', () => {
  expect(
    validProjectsRecordRead(
      'projects.linked-work',
      { target: { id: 'missing', type: 'crm_item' }, tasks: [{ id: 'unexpected' }], projects: [] },
      'owner',
      'missing',
    ),
  ).toBe(false);
  const task = mockProjectsRecord('projects.task', 'owner', 'task') as Record<string, unknown>;
  expect(validProjectsRecordRead('projects.task', task, 'viewer', 'task')).toBe(false);
  expect(
    validProjectsRecordRead(
      'projects.task',
      { ...task, capabilities: { 'project:read': false } },
      'owner',
      'task',
    ),
  ).toBe(false);
  expect(
    validProjectsRecordRead(
      'projects.task',
      { ...task, subtasks: [{ id: 'child', parentTaskId: 'other', projectId: 'project' }] },
      'owner',
      'task',
    ),
  ).toBe(false);
});

it('uses the absent fixture for both program and variant and for the download boundary', () => {
  const cases = projectsRecordChecks('owner');
  expect(cases).toContainEqual(['projects.variant-kit', 404, 'missingRecordId']);
  expect(projectsRecordReads['projects.variant-kit'].path.replaceAll(':id', 'missing')).toBe(
    '/api/v1/programs/missing/variants/missing/kit',
  );
  expect(cases).toContainEqual(['projects.program-report', 404, 'missingRecordId']);
  expect(projectsRecordReads['projects.program-report'].path).toBe('/api/v1/programs/:id/report?format=csv');
});
it('rejects mismatched bridge records and exposed money', () => {
  const valid = (name: string, data: unknown) =>
    validProjectsRecordRead('projects.' + name, data, 'member2', 'example');
  expect(valid('time-off', { available: true, days: [{ userId: 'other' }] })).toBe(false);
  expect(
    valid('integration-search', [
      { id: 'item', type: 'crm_account', title: 'Example', url: '/crm', meta: { boardId: 'board' } },
    ]),
  ).toBe(false);
  expect(valid('program-pulse-jobs', { available: false, reason: 'no_access' })).toBe(false);
  expect(validProjectsRecordRead('projects.program-pulse-jobs', { available: true, jobs: [] }, 'guest')).toBe(
    false,
  );
  expect(
    validProjectsRecordRead(
      'projects.program-pulse-jobs',
      { available: false, reason: 'no_access', jobs: [] },
      'guest',
    ),
  ).toBe(false);
  expect(valid('program-pulse-jobs', { available: false, reason: 'no_access', jobs: [] })).toBe(false);
  const profit = mockProjectsRecord('projects.pulse-profit', 'member2', 'example') as {
    totals: Record<string, unknown>;
  };
  expect(valid('pulse-profit', { ...profit, moneyHidden: false })).toBe(false);
  expect(valid('pulse-profit', { ...profit, totals: { ...profit.totals, costCents: 50 } })).toBe(false);
  const dashboard = mockProjectsRecord('projects.program-dashboard', 'member2') as {
    month: Record<string, unknown>;
  };
  expect(valid('program-dashboard', { ...dashboard, month: { ...dashboard.month, revenueCents: '1' } })).toBe(
    false,
  );
});

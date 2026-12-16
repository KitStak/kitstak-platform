import { expect, it } from 'vitest';
import {
  mockProjectsRecord,
  projectsRecordChecks,
  projectsRecordReads,
  validProjectsRecordRead,
} from '../scripts/projects-record-reads';

const ids = new Map([
  ['projectId', '00000000-0000-4000-8000-000000000011'],
  ['projectKey', 'FRA'],
  ['taskId', 'task'],
  ['missingRecordId', 'missing'],
]);
const roles = ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest'];

it.each(roles)('checks all Projects record routes for %s', (role) => {
  const cases = projectsRecordChecks(role);
  expect(cases).toHaveLength(35);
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
      route === 'projects.record-links'
        ? 'projectKey'
        : path.startsWith('/api/v1/tasks/')
          ? 'taskId'
          : path.startsWith('/api/v1/projects/')
            ? 'projectId'
            : path.includes(':id')
              ? 'missingRecordId'
              : undefined;
    expect(key).toBe(fixture);
    const absent =
      route === 'projects.record-links-uuid' ||
      (fixture === 'missingRecordId' && !path.startsWith('/api/v1/links?'));
    const hidden =
      role === 'guest' && (fixture === 'taskId' || fixture === 'projectId' || fixture === 'projectKey');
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
    if (fixture === 'taskId' || fixture === 'missingRecordId')
      expect(validProjectsRecordRead(route, data, role, 'different'), route).toBe(false);
  }
  expect(paths.size).toBe(34);
  expect(cases.filter(([, status]) => status === 200)).toHaveLength(
    role === 'guest' ? 2 : role === 'viewer' ? 8 : 9,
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

import { expect, it } from 'vitest';
import { extraProjectReads, extraProjectChecks, validExtraProjectRead } from '../scripts/project-extra-reads';
import { projectExtraMock } from './project-extra-mock';

const projectId = '00000000-0000-4000-8000-000000000001';
const roles = ['owner', 'admin', 'member1', 'member2', 'member3', 'member4', 'viewer', 'guest'];

it.each(roles)('checks project visibility and response shape for %s', async (role) => {
  const checks = extraProjectChecks(role);
  expect(checks).toHaveLength(20);
  expect(checks.filter(([, status]) => status === 404)).toHaveLength(role === 'guest' ? 12 : 0);
  const paths = new Set<string>();
  for (const [route, status, key] of checks) {
    const path = extraProjectReads[route as keyof typeof extraProjectReads].path;
    paths.add(path);
    expect(key).toBe(path.includes(':id') ? 'projectId' : undefined);
    expect(validExtraProjectRead(route, {}, projectId)).toBe(false);
    expect(validExtraProjectRead(route, [{}], projectId)).toBe(false);
    const url = new URL(path.replace(':id', projectId), 'http://127.0.0.1:3741');
    const response = projectExtraMock(
      url,
      (role === 'guest' ? 'lucas' : 'maya') + '@northwind-robotics.example',
      projectId,
    )!;
    expect(response.status, path).toBe(status);
    const body = await response.json();
    if (status === 200)
      expect(validExtraProjectRead(route, body.data, key ? projectId : undefined), route).toBe(true);
    else expect(body).toEqual({ error: { code: 'NOT_FOUND' } });
  }
  expect(paths.size).toBe(20);
});

it('rejects missing or foreign project records while allowing shared custom fields', () => {
  const foreign = { id: 'item', projectId: 'other' };
  for (const resource of [
    'tasks',
    'links',
    'files',
    'project-forms',
    'updates',
    'views',
    'project-fields',
    'project-automations',
  ]) {
    expect(validExtraProjectRead('projects.' + resource, [foreign], projectId)).toBe(false);
    expect(validExtraProjectRead('projects.' + resource, [])).toBe(false);
  }
  expect(validExtraProjectRead('projects.tasks', [], projectId)).toBe(false);
  expect(validExtraProjectRead('projects.activity', { items: [foreign], nextCursor: null }, projectId)).toBe(
    false,
  );
  expect(
    validExtraProjectRead('projects.project-goals', [{ id: 'g', projectIds: ['other'] }], projectId),
  ).toBe(false);
  expect(
    validExtraProjectRead('projects.project-goals', [{ id: 'g', keyResults: [{ projectId }] }], projectId),
  ).toBe(true);
  expect(
    validExtraProjectRead('projects.project-fields', [{ id: 'field', projectId: null }], projectId),
  ).toBe(true);
  expect(validExtraProjectRead('projects.cycles', [], projectId)).toBe(false);
});

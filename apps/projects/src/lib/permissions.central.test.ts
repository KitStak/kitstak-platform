// T-08: Projects' org and project roles come from the central role templates. The minimum role tables and the
// server checks through `authorize()` must agree with them; the golden snapshot in @kitstak/permissions pins that
// no role changed.
import { describe, expect, it } from 'vitest';
import { orgAllows, projectAllows, projectReach } from '@/server/domain/authz';
import {
  canOrg,
  canProject,
  ORG_ACTION_MIN,
  ORG_ROLES,
  PROJECT_ACTION_MIN,
  type OrgAction,
  type ProjectAction,
} from './permissions';

const reader = { orgId: 'org', userId: 'user' };
const orgRank = { owner: 5, admin: 4, member: 3, viewer: 2, guest: 1 } as const;
const projectRank = { owner: 4, editor: 3, commenter: 2, viewer: 1 } as const;
const projectRoles = ['owner', 'editor', 'commenter', 'viewer'] as const;

describe('Projects roles through the central model', () => {
  it.each(ORG_ROLES)('org role %s holds exactly the actions its minimum role allows', (role) => {
    for (const action of Object.keys(ORG_ACTION_MIN) as OrgAction[]) {
      const expected = orgRank[role] >= orgRank[ORG_ACTION_MIN[action]];
      expect(canOrg(role, action), action).toBe(expected);
      expect(orgAllows(reader, role, action), action).toBe(expected);
    }
    expect(orgAllows(reader, null, 'member:read')).toBe(false);
  });

  it.each(projectRoles)('project role %s holds exactly the actions its minimum role allows', (role) => {
    for (const action of Object.keys(PROJECT_ACTION_MIN) as Exclude<ProjectAction, 'money:read'>[]) {
      const expected = projectRank[role] >= projectRank[PROJECT_ACTION_MIN[action]];
      expect(canProject(role, action), action).toBe(expected);
      expect(projectAllows(reader, 'p1', role, action), action).toBe(expected);
    }
    // Money is never a role permission: only an explicit membership at the program's minimum (canReadMoney).
    expect(projectAllows(reader, 'p1', role, 'money:read')).toBe(false);
  });

  it('gives a project role nothing without a role', () => {
    expect(projectAllows(reader, 'p1', null, 'project:read')).toBe(false);
  });
});

it('requires a current project grant even for existing project owners and limits custom grants', () => {
  const guest = {
    app: 'projects',
    role: 'projects.guest',
    permissions: [],
    scopes: { project: ['p1'] },
  } as const;
  const custom = {
    ...guest,
    role: 'custom:r',
    permissions: ['projects.projects.read'],
    scopes: { project: ['p2'] },
  };
  const person = { ...reader, assignments: [guest, custom] };
  expect(projectReach(person.assignments)).toEqual(['p1', 'p2']);
  expect(projectAllows(person, 'p1', 'owner', 'project:update')).toBe(true);
  expect(projectAllows(person, 'p2', 'owner', 'project:read')).toBe(true);
  expect(projectAllows(person, 'p2', 'owner', 'project:update')).toBe(false);
  expect(projectAllows(person, 'p3', 'owner', 'project:read')).toBe(false);
  expect(projectAllows({ ...reader, assignments: [] }, 'p1', 'owner', 'project:read')).toBe(false);
  expect(projectReach([{ ...guest, scopes: {} }])).toEqual([]);
});

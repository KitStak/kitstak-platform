import { describe, expect, it } from 'vitest';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import { TEMPLATES } from '@kitstak/permissions/apps/projects';
import { projectRoleAllows } from './authorize';

const PRICES = 'projects.pricing.manage';
const reader = { orgId: 'org', userId: 'user' };
const grant = (id: string, scopes?: RoleAssignment['scopes'], permissions?: string[]): RoleAssignment => ({
  app: 'projects',
  role: id,
  permissions: permissions ?? [...(TEMPLATES.find((t) => t.id === id)?.permissions ?? [])],
  scopes: scopes ?? { project: 'all' },
});

describe('projectRoleAllows', () => {
  it('lets only an owner of the project manage prices', () => {
    expect(projectRoleAllows(reader, 'a', 'owner', PRICES)).toBe(true);
    for (const role of ['editor', 'commenter', 'viewer', null] as const)
      expect(projectRoleAllows(reader, 'a', role, PRICES)).toBe(false);
    expect(projectRoleAllows(reader, 'a', 'editor', 'projects.projects.update')).toBe(true);
  });

  it('keeps shared roles inside their projects, and an empty set is no access', () => {
    const member = { ...reader, assignments: [grant('projects.member', { project: ['a'] })] };
    expect(projectRoleAllows(member, 'a', 'owner', PRICES)).toBe(true);
    expect(projectRoleAllows(member, 'b', 'owner', PRICES)).toBe(false);
    expect(projectRoleAllows({ ...reader, assignments: [] }, 'a', 'owner', PRICES)).toBe(false);
  });

  it('lets a custom role grant the right itself', () => {
    const custom = {
      ...reader,
      assignments: [
        grant('projects.member'),
        grant('custom', { project: ['a'] }, ['projects.projects.read', PRICES]),
      ],
    };
    expect(projectRoleAllows(custom, 'a', 'editor', PRICES)).toBe(true);
    expect(projectRoleAllows(custom, 'b', 'editor', PRICES)).toBe(false);
  });
});

import { expect, it } from 'vitest';
import { searchChecker, searchRoles } from './permissions';
import { searchProjects } from './sources/projects';
import type { SearchContext } from './context';
const ctx = { orgId: 'org', userId: 'member', orgRoleRaw: 'member' };
it('does not accept supporting roles from another app or a revoked membership', () => {
  const grants = searchRoles(['crm.admin', 'pulse.viewer', 'unknown']);
  expect(searchChecker(ctx, 'crm', grants)('crm.boards.read_all')).toBe(true);
  expect(searchChecker(ctx, 'pulse', grants)('crm.boards.read_all')).toBe(false);
  expect(searchChecker(ctx, 'pulse', grants)('pulse.jobs.manage')).toBe(false);
  expect(searchChecker(ctx, 'pulse', grants)('pulse.workspace.read')).toBe(true);
  expect(
    searchChecker({ ...ctx, orgRoleRaw: 'deactivated:member,owner' }, 'crm', grants)('crm.boards.read_all'),
  ).toBe(false);
  expect(searchChecker(ctx, 'crm', [])('crm.boards.read')).toBe(false);
});
it('checks each private project and task against the actual membership after the SQL filter', async () => {
  const hidden = {
    id: 'hidden',
    key: 'X',
    name: 'Hidden',
    project: 'Hidden',
    visibility: 'private',
    member_role: null,
  };
  const visible = { ...hidden, id: 'visible', key: 'Y', name: 'Visible', member_role: 'viewer' };
  const input = {
    ...ctx,
    query: 'visible',
    appUrl: { projects: 'https://projects.example.test' },
    db: { execute: async () => ({ rows: [hidden, visible] }) },
  } as unknown as SearchContext;
  const records = (await searchProjects(input)).filter((r) => r.kind === 'project' || r.kind === 'task');
  expect(records.map((r) => r.id)).toEqual(['visible', 'visible']);
});

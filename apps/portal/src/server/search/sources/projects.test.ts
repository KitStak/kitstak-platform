import { expect, it, vi } from 'vitest';
import type { SearchContext } from '../context';
import { searchProjects } from './projects';

vi.mock('@kitstak/db/member-roles', () => ({
  usesCoreRoles: () => true,
  resolveAppAssignments: async () => [
    { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: ['a'] } },
    { app: 'projects', role: 'projects.guest', permissions: [], scopes: { project: ['b'] } },
  ],
}));

it('checks scoped implicit access using the parent project ID for both projects and tasks', async () => {
  const rows = ['a', 'b'].map((id) => ({
    id,
    project_id: id,
    key: id,
    visibility: 'org',
    member_role: null,
  }));
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows })
    .mockResolvedValueOnce({ rows: rows.map((row) => ({ ...row, id: 'task-' + row.id })) })
    .mockResolvedValueOnce({ rows: [{ live: false }] });
  const input = {
    orgId: 'org',
    userId: 'member',
    orgRoleRaw: 'member',
    query: 'visible',
    appUrl: { projects: 'https://projects.example.test' },
    db: { execute },
  } as unknown as SearchContext;
  const records = (await searchProjects(input)).filter((r) => r.kind === 'project' || r.kind === 'task');
  expect(records.map((r) => r.id)).toEqual(['a', 'task-a']);
});

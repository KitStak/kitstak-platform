import { expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { visibleProjects } from '@kitstak/pm-bridge';
import { projectOrgRole } from '@kitstak/pm-bridge/permissions';
import { createTestOrg, databaseReady } from '@/test/db';
import { createProject, listProjects } from './projects';
import { requireProject } from './access';
import { requirePermission } from '../request-permission';

it.skipIf(!(await databaseReady()))(
  'keeps implicit Projects and bridge access local to each template scope',
  async () => {
    const org = await createTestOrg('scoped-project');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('admin');
      const a = await createProject(owner, { key: 'AAA', name: 'Assigned', visibility: 'org' });
      const b = await createProject(owner, { key: 'BBB', name: 'Guest only', visibility: 'org' });
      const c = await createProject(owner, { key: 'CCC', name: 'Private', visibility: 'private' });
      const assignments = [
        { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [a.id, c.id] } },
        { app: 'projects', role: 'projects.guest', permissions: [], scopes: { project: [b.id] } },
      ] as const;
      const orgRole = projectOrgRole(assignments, actor.orgRole);
      expect(orgRole).toBe('guest');
      const ctx = { ...actor, orgRole, assignments };
      expect((await requireProject(ctx, { id: a.id }, 'task:create')).role).toBe('editor');
      // The [key] route accepts both a human key and a UUID. Neither form may bypass project reach.
      for (const key of ['AAA', a.id])
        await expect(requirePermission(ctx, 'project:read', { key })).resolves.toBeUndefined();
      for (const key of ['BBB', b.id, 'CCC', c.id])
        await expect(requirePermission(ctx, 'project:read', { key })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      for (const id of [b.id, c.id])
        await expect(requireProject(ctx, { id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await listProjects(ctx)).toMatchObject([{ id: a.id, role: 'editor' }]);
      const visible = visibleProjects({ role: orgRole, grants: assignments }, actor.userId);
      const result = await drizzle(org.pool).execute(
        sql`select p.id from pm.projects p where p.org_id = ${org.orgId} and ${visible}`,
      );
      expect(result.rows).toEqual([{ id: a.id }]);
    } finally {
      await org.destroy();
    }
  },
);

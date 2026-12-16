import { expect, it, vi } from 'vitest';
import { resolveAppAssignments, templateAssignment, customAssignment } from '@kitstak/db/member-roles';
import { projectReach, projectOrgRole } from '@kitstak/pm-bridge/permissions';
import { db } from '@/server/db';
import { createTestOrg, databaseReady } from '@/test/db';
import {
  createProject,
  deleteProject,
  listProjects,
  restoreProject,
  updateProject,
  reorderProject,
} from './projects';
import { createSpace, deleteSpace, listSpaces, updateSpace } from './spaces';
import { orgAllows } from './authz';
import { requirePermission } from '../request-permission';

const testDb = it.skipIf(!(await databaseReady()));
testDb(
  'T-08 requires the whole space to be visible even with a separate unrestricted custom space grant',
  async () => {
    const org = await createTestOrg('mixed-spaces');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const space = await createSpace(owner, { name: 'Mixed', isPrivate: true });
      const a = await createProject(owner, {
        key: 'AAA',
        name: 'Assigned',
        spaceId: space.id,
        visibility: 'org',
      });
      const b = await createProject(owner, {
        key: 'BBB',
        name: 'Private',
        spaceId: space.id,
        visibility: 'private',
      });
      // A NULL owner is not an ownership grant, including under a negated SQL check.
      await org.query('update pm.projects set owner_id=null where id=$1', [b.id]);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
      const scopes = { project: [a.id] };
      const custom = customAssignment(
        'projects',
        'test',
        [
          { permission: 'projects.spaces.manage', effect: 'grant' },
          { permission: 'projects.projects.read', effect: 'grant' },
        ],
        scopes,
      );
      for (const grant of [
        custom,
        ...['owner', 'admin', 'member'].map((r) => templateAssignment('projects', 'projects.' + r, scopes)!),
      ]) {
        const ctx = { ...actor, assignments: [grant], orgRole: projectOrgRole([grant], actor.orgRole) };
        await expect(requirePermission(ctx, 'space:manage', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      const [role] = await org.query<{ id: string }>(
        "insert into core.roles(org_id,app,label) values ($1,'projects','Space manager') returning id",
        [org.orgId],
      );
      await org.query(
        "insert into core.role_permissions(role_id,permission) values ($1,'projects.spaces.manage')",
        [role.id],
      );
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'projects','projects.member',$3)",
        [org.orgId, actor.userId, scopes],
      );
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values ($1,$2,'projects',$3,$4)",
        [org.orgId, actor.userId, role.id, { project: 'all' }],
      );
      const assignments = await resolveAppAssignments(
        db,
        { orgId: org.orgId, userId: actor.userId, app: 'projects' },
        [],
      );
      const mixed = { ...actor, orgRole: projectOrgRole(assignments, actor.orgRole), assignments };
      expect(projectReach(assignments)).toEqual([a.id]);
      const ordinary = {
        ...actor,
        assignments: [templateAssignment('projects', 'projects.member', { project: 'all' })!],
      };
      // Workspace settings access does not imply visibility of private projects.
      await org.query(
        "insert into core.role_permissions(role_id,permission) values ($1,'projects.workspace.manage')",
        [role.id],
      );
      const settings = {
        ...mixed,
        assignments: await resolveAppAssignments(
          db,
          { orgId: org.orgId, userId: actor.userId, app: 'projects' },
          [],
        ),
      };
      expect(projectReach(settings.assignments)).toEqual([a.id]);
      for (const reader of [mixed, ordinary, settings]) {
        expect(orgAllows(reader, reader.orgRole, 'space:manage')).toBe(true);
        expect(orgAllows(reader, reader.orgRole, 'workspace:manage')).toBe(reader === settings);
        expect((await listProjects(reader)).map((p) => p.id)).toEqual([a.id]);
        expect(await listSpaces(reader)).toMatchObject([{ id: space.id, projectCount: 1 }]);
        await expect(updateSpace(reader, space.id, { name: 'Renamed' })).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await expect(updateSpace(reader, space.id, { archived: true })).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await expect(deleteSpace(reader, space.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expect(await listSpaces(owner)).toMatchObject([{ name: 'Mixed', projectCount: 2 }]);
      await deleteSpace(owner, space.id);
      expect(await org.query('select space_id from pm.projects where id=$1', [b.id])).toEqual([
        { space_id: null },
      ]);
      const empty = await createSpace(mixed, { name: 'Empty' });
      await updateSpace(mixed, empty.id, { name: 'New' });
      await updateProject(owner, a.id, { spaceId: empty.id });
      await reorderProject(owner, b.id, 'a1', empty.id);
      await deleteProject(owner, b.id);
      await expect(updateSpace(mixed, empty.id, { archived: true })).resolves.toMatchObject({ name: 'New' });
      await deleteSpace(mixed, empty.id);
      expect(await org.query('select space_id from pm.projects where id=$1', [a.id])).toEqual([
        { space_id: null },
      ]);
      expect((await restoreProject(owner, b.id)).spaceId).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);

testDb(
  'T-08 rechecks project visibility after a concurrent change before detaching the project',
  async () => {
    const org = await createTestOrg('space-lock');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const space = await createSpace(owner, { name: 'Shared' });
      const project = await createProject(owner, {
        name: 'Shared project',
        key: 'LCK',
        spaceId: space.id,
        visibility: 'org',
      });
      let outcome: Promise<unknown> | undefined;
      await org.tx(async (tx) => {
        await tx.query("update pm.projects set visibility='private' where id=$1", [project.id]);
        outcome = deleteSpace(actor, space.id).catch((error) => error);
        await vi.waitFor(
          async () => {
            await tx.query('select pg_stat_clear_snapshot()');
            const result = await tx.query(
              'select exists(select 1 from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))) as waiting',
            );
            expect(result.rows[0].waiting).toBe(true);
          },
          { timeout: 8000 },
        );
      });
      await expect(outcome).resolves.toMatchObject({ code: 'FORBIDDEN' });
      expect(await listSpaces(owner)).toMatchObject([{ id: space.id, projectCount: 1 }]);
    } finally {
      await org.destroy();
    }
  },
);

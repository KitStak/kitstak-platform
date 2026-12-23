/**
 * CFG-10 (CONFIGURATION_MATRIX.md sections 4.2 and 4.3): the Projects scoped user S-5 (a private
 * project and an org member who is not on it) and the Projects part of N-1 (another workspace's
 * project id). The pure rule is pinned by the `projects/private-*` rows of the role contract; here
 * the database decides, through the same domain functions the routes call.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../domain/_shared';
import {
  addProjectMembers,
  createProject,
  getProjectDetail,
  listProjects,
  updateProject,
} from '../domain/projects';
import { search } from '../domain/search';
import { createTask } from '../domain/tasks';

const ready = await databaseReady();

describe.skipIf(!ready)('Projects scoped users and other workspaces', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let admin: DomainContext;
  let member: DomainContext;
  let viewer: DomainContext;
  let stranger: DomainContext;
  let secret: string;
  let open: string;

  const missing = { code: 'NOT_FOUND' };
  const taskCount = async () =>
    (
      await org.query<{ n: number }>('select count(*)::int as n from pm.tasks where project_id = $1', [
        secret,
      ])
    )[0]!.n;

  beforeAll(async () => {
    org = await createTestOrg('scoped-users');
    other = await createTestOrg('scoped-users-other');
    owner = await org.member('owner');
    admin = await org.member('admin');
    member = await org.member('member');
    viewer = await org.member('viewer');
    stranger = await other.member('owner');
    secret = (await createProject(owner, { key: 'SEC', name: 'Quiet launch', visibility: 'private' })).id;
    open = (await createProject(owner, { key: 'OPN', name: 'Open launch', visibility: 'org' })).id;
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  describe('S-5: a private project and an org member who is not on it', () => {
    it('reads the private project as missing, by id and by key, and keeps reading the open one', async () => {
      for (const ctx of [member, viewer]) {
        await expect(getProjectDetail(ctx, { id: secret })).rejects.toMatchObject(missing);
        await expect(getProjectDetail(ctx, { key: 'SEC' })).rejects.toMatchObject(missing);
        expect((await getProjectDetail(ctx, { id: open })).id).toBe(open);
      }
    });

    it('does not list or find it', async () => {
      for (const ctx of [member, viewer]) {
        const listed = (await listProjects(ctx)).map((project) => project.id);
        expect(listed).toContain(open);
        expect(listed).not.toContain(secret);
        const found = (await search(ctx, 'launch')).projects.map((project) => project.id);
        expect(found).toEqual([open]);
      }
    });

    it('cannot write into it: missing, and nothing is stored', async () => {
      const before = await taskCount();
      await expect(createTask(member, { projectId: secret, title: 'Slipped in' })).rejects.toMatchObject(
        missing,
      );
      await expect(updateProject(member, secret, { name: 'Renamed' })).rejects.toMatchObject(missing);
      await expect(
        addProjectMembers(member, secret, [{ userId: member.userId, role: 'owner' }]),
      ).rejects.toMatchObject(missing);
      expect(await taskCount()).toBe(before);
      expect((await getProjectDetail(owner, { id: secret })).name).toBe('Quiet launch');
    });

    it('an org admin and the person who made it read it', async () => {
      expect((await getProjectDetail(admin, { id: secret })).id).toBe(secret);
      expect((await listProjects(owner)).map((project) => project.id)).toContain(secret);
    });

    it('once added as a viewer the member reads it and still cannot write', async () => {
      await addProjectMembers(owner, secret, [{ userId: member.userId, role: 'viewer' }]);
      expect((await getProjectDetail(member, { id: secret })).id).toBe(secret);
      expect((await listProjects(member)).map((project) => project.id)).toContain(secret);
      await expect(createTask(member, { projectId: secret, title: 'Still not mine' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      // The other member, never added, still reads nothing.
      await expect(getProjectDetail(viewer, { id: secret })).rejects.toMatchObject(missing);
    });
  });

  describe("N-1: another workspace's project id", () => {
    it('reads as missing, lists nothing and takes no write, open project or private', async () => {
      for (const id of [open, secret]) {
        await expect(getProjectDetail(stranger, { id })).rejects.toMatchObject(missing);
        await expect(updateProject(stranger, id, { name: 'Taken' })).rejects.toMatchObject(missing);
        await expect(createTask(stranger, { projectId: id, title: 'Cross org' })).rejects.toMatchObject(
          missing,
        );
      }
      await expect(getProjectDetail(stranger, { key: 'OPN' })).rejects.toMatchObject(missing);
      expect(await listProjects(stranger)).toEqual([]);
      expect((await search(stranger, 'launch')).projects).toEqual([]);
      expect((await getProjectDetail(owner, { id: open })).name).toBe('Open launch');
    });
  });
});

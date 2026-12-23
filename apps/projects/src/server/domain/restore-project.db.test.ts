/** AZ-21: a person brings a deleted project back exactly when they may delete it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { PROJECT_ROLES } from '@/lib/constants';
import type { DomainContext } from './_shared';
import { createProject, deleteProject, restoreProject } from './projects';

const ready = await databaseReady();

describe.skipIf(!ready)('who may restore a project', () => {
  let org: TestOrg;
  let owner: DomainContext;
  const people: Record<string, DomainContext> = {};
  let projectId = '';

  beforeAll(async () => {
    org = await createTestOrg('restore-project');
    owner = await org.member('owner', 'Olive');
    const project = await createProject(owner, { name: 'Brought back', key: 'BACK', visibility: 'org' });
    projectId = project.id;
    for (const role of PROJECT_ROLES) {
      const ctx = await org.member('member', `Project ${role}`);
      people['project ' + role] = ctx;
      await org.query(
        'insert into pm.project_members (project_id, user_id, role, org_id) values ($1, $2, $3, $4)',
        [projectId, ctx.userId, role, org.orgId],
      );
    }
    people['no project role'] = await org.member('member', 'Not on it');
    people['org admin'] = await org.member('admin', 'Ada');
    people['org guest'] = await org.member('guest', 'Gus');
  });
  afterAll(async () => org?.destroy());

  it('gives the same answer as deleting it, for every role', async () => {
    const answer = (run: Promise<unknown>) =>
      run.then(
        () => 'yes',
        () => 'no',
      );
    const live = 'update pm.projects set deleted_at = null where id = $1';
    const trashed = 'update pm.projects set deleted_at = now() where id = $1';
    const deletes: Record<string, string> = {};
    const restores: Record<string, string> = {};
    for (const [name, ctx] of Object.entries({ 'org owner': owner, ...people })) {
      await org.query(live, [projectId]);
      deletes[name] = await answer(deleteProject(ctx, projectId));
      await org.query(trashed, [projectId]);
      restores[name] = await answer(restoreProject(ctx, projectId));
    }
    expect(restores).toEqual(deletes);
    expect(
      Object.keys(restores)
        .filter((name) => restores[name] === 'yes')
        .sort(),
    ).toEqual(['org admin', 'org owner', 'project owner']);
  });
});

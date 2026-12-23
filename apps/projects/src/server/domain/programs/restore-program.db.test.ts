/** F-197: a person brings a deleted program back exactly when they may delete it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { PROJECT_ROLES } from '@/lib/constants';
import type { DomainContext } from '../_shared';
import { createProject } from '../projects';
import { fixturePayload } from './fixture';
import { createProgram, deleteProgram, restoreProgram } from './index';

vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgHasProjectsModule: async () => true,
}));

const ready = await databaseReady(['pm.projects', 'pm.program_settings']);

describe.skipIf(!ready)('who may restore a program', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  const people: Record<string, DomainContext> = {};
  let programId = '';
  const key = 'BACKP';

  const isDeleted = async () => {
    const rows = await org.query('select deleted_at from pm.projects where id = $1', [programId]);
    return rows[0]?.deleted_at !== null;
  };
  const restoredEntries = async () => {
    const rows = await org.query(
      `select count(*)::int as n from pm.activity where entity_id = $1 and verb = 'program.restored'`,
      [programId],
    );
    return rows[0]?.n;
  };

  beforeAll(async () => {
    org = await createTestOrg('restore-program');
    other = await createTestOrg('restore-program-other');
    owner = await org.member('owner', 'Olive');
    await createProgram(
      owner,
      fixturePayload({
        key,
        name: 'Brought back',
        ownerId: owner.userId,
        startDate: '2026-11-25',
        withSchedule: false,
      }),
    );
    const rows = await org.query('select id from pm.projects where org_id = $1 and key = $2', [
      org.orgId,
      key,
    ]);
    programId = String(rows[0]?.id);
    await org.query(`update pm.projects set visibility = 'org' where id = $1`, [programId]);
    for (const role of PROJECT_ROLES) {
      const ctx = await org.member('member', `Program ${role}`);
      people['program ' + role] = ctx;
      await org.query(
        'insert into pm.project_members (project_id, user_id, role, org_id) values ($1, $2, $3, $4)',
        [programId, ctx.userId, role, org.orgId],
      );
    }
    people['no program role'] = await org.member('member', 'Not on it');
    people['org admin'] = await org.member('admin', 'Ada');
    people['org guest'] = await org.member('guest', 'Gus');
    people['owner of another org'] = await other.member('owner', 'Otto');
  });
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });
  beforeEach(async () => {
    await org.query('update pm.projects set deleted_at = now() where id = $1', [programId]);
    await org.query(`delete from pm.activity where entity_id = $1 and verb = 'program.restored'`, [
      programId,
    ]);
  });

  it('gives the same answer as deleting it, for every role', async () => {
    const answer = (run: Promise<unknown>) =>
      run.then(
        () => 'yes',
        () => 'no',
      );
    const deletes: Record<string, string> = {};
    const restores: Record<string, string> = {};
    for (const [name, ctx] of Object.entries({ 'org owner': owner, ...people })) {
      await org.query('update pm.projects set deleted_at = null where id = $1', [programId]);
      deletes[name] = await answer(deleteProgram(ctx, key));
      await org.query('update pm.projects set deleted_at = now() where id = $1', [programId]);
      restores[name] = await answer(restoreProgram(ctx, key));
      expect(await isDeleted(), name).toBe(restores[name] === 'no');
    }
    expect(restores).toEqual(deletes);
    expect(
      Object.keys(restores)
        .filter((name) => restores[name] === 'yes')
        .sort(),
    ).toEqual(['org admin', 'org owner', 'program owner']);
  });

  it.each(['program editor', 'no program role', 'org guest', 'owner of another org'])(
    'answers not found to %s and writes nothing',
    async (name) => {
      await expect(restoreProgram(people[name]!, key)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await isDeleted()).toBe(true);
      expect(await restoredEntries()).toBe(0);
    },
  );

  it('restores it for the owner and records it once', async () => {
    await restoreProgram(owner, key);
    expect(await isDeleted()).toBe(false);
    expect(await restoredEntries()).toBe(1);
  });

  it('says that the key is in use only to a person who may restore it', async () => {
    await createProject(owner, { name: 'Took the key', key, visibility: 'org' });
    await expect(restoreProgram(people['no program role']!, key)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(restoreProgram(owner, key)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await isDeleted()).toBe(true);
  });
});

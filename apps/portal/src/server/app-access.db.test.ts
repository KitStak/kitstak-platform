import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import { launcherGrants } from './app-access';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Launcher visibility tests require DATABASE_URL');

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createPgDb> | null }));
vi.mock('./db', () => ({
  get db() {
    return state.db;
  },
}));

test.skipIf(!connectionString)(
  'shows Projects to a guest only with a live relationship in scope',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    const orgId = randomUUID(),
      userId = randomUUID(),
      project = randomUUID();
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
    state.db = createPgDb(pool);
    const read = async () =>
      (await launcherGrants(orgId, userId, (app) => app === 'projects')).get('projects');
    try {
      await pool.query('BEGIN');
      await pool.query("insert into core.organization(id,name,slug,created_at) values ($1,'Test',$2,now())", [
        orgId,
        orgId,
      ]);
      await pool.query(
        'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
        [userId, 'Guest', userId + '@example.test'],
      );
      await pool.query(
        "insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,'guest',now())",
        [randomUUID(), orgId, userId],
      );
      await pool.query(
        "insert into pm.projects(id,org_id,key,name,position,visibility) values ($1,$2,'ZQX','Guest project','1','org')",
        [project, orgId],
      );
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'projects','projects.guest',$3)",
        [orgId, userId, { project: 'all' }],
      );
      expect(await read()).toEqual([]);
      await pool.query('insert into pm.project_members(org_id,project_id,user_id) values ($1,$2,$3)', [
        orgId,
        project,
        userId,
      ]);
      expect(await read()).toMatchObject([{ role: 'projects.guest', permissions: [] }]);
      for (const id of [randomUUID(), project]) {
        await pool.query('update core.member_roles set scopes=$2 where org_id=$1', [
          orgId,
          { project: [id] },
        ]);
        expect(await read()).toHaveLength(id === project ? 1 : 0);
      }
      await pool.query('delete from pm.project_members where project_id=$1', [project]);
      expect(await read()).toEqual([]);
      await pool.query('update pm.projects set owner_id=$2 where id=$1', [project, userId]);
      expect(await read()).toHaveLength(1);
      await pool.query('update pm.projects set deleted_at=now() where id=$1', [project]);
      expect(await read()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await pool.query('ROLLBACK');
      await pool.end();
    }
  },
  30000,
);

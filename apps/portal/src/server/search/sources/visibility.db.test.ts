import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import type { SearchContext } from '../context';
import { searchCrm } from './crm';
import { searchProjects } from './projects';

vi.mock('server-only', () => ({}));

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal search visibility tests require DATABASE_URL');

test.skipIf(!connectionString)(
  'private records follow membership grants, revocations and secondary admin roles',
  async () => {
    // A single connection keeps every search and fixture in the same rolled-back transaction.
    const pool = new pg.Pool({ connectionString, max: 1 });
    const orgId = randomUUID(),
      userId = randomUUID(),
      project = randomUUID(),
      board = randomUUID(),
      workspace = randomUUID();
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
        "insert into pm.projects(id,org_id,key,name,position,visibility) values ($1,$2,'ZQX','Zqx project','1','private')",
        [project, orgId],
      );
      await pool.query("insert into crm.workspaces(id,org_id,name,position) values ($1,$2,'Search','1')", [
        workspace,
        orgId,
      ]);
      await pool.query(
        "insert into crm.boards(id,org_id,workspace_id,name,position,privacy) values ($1,$2,$3,'Zqx board','1','private')",
        [board, orgId, workspace],
      );
      const ctx: SearchContext = {
        db: createPgDb(pool),
        orgId,
        orgSlug: orgId,
        userId,
        orgRoleRaw: 'guest',
        query: 'Zqx',
        appUrl: {
          crm: 'https://crm.example.test',
          projects: 'https://projects.example.test',
        } as SearchContext['appUrl'],
      };
      async function check(orgRoleRaw: string, visible: boolean) {
        expect((await searchCrm({ ...ctx, orgRoleRaw })).some((r) => r.id === board)).toBe(visible);
        expect((await searchProjects({ ...ctx, orgRoleRaw })).some((r) => r.id === project)).toBe(visible);
      }
      await check('guest', false);
      await pool.query('insert into pm.project_members(org_id,project_id,user_id) values ($1,$2,$3)', [
        orgId,
        project,
        userId,
      ]);
      await pool.query('insert into crm.board_members(org_id,board_id,user_id) values ($1,$2,$3)', [
        orgId,
        board,
        userId,
      ]);
      await check('guest', true);
      await pool.query('delete from pm.project_members where project_id=$1', [project]);
      await pool.query('delete from crm.board_members where board_id=$1', [board]);
      await check('guest', false);
      await check('member', false);
      await check('member,admin', true);
    } finally {
      await pool.query('ROLLBACK');
      await pool.end();
    }
  },
);

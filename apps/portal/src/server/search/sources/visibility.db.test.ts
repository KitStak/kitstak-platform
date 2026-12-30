import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import type { SearchContext } from '../context';
import { searchCrm } from './crm';
import { searchProjects } from './projects';

vi.mock('server-only', () => ({}));
const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal search visibility tests require DATABASE_URL');

test.skipIf(!connectionString)(
  'private records follow membership grants, revocations and secondary admin roles',
  async () => {
    // A single connection keeps every search and fixture in the same rolled-back transaction.
    // Dynamic imports can outlast pg's default idle timeout. Keep the transaction on the same connection.
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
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

      // The network allow list of the CRM covers its rows here, and no other app's (F-258).
      const list = JSON.stringify({
        kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
      });
      await pool.query('update core.organization set metadata = $2 where id = $1', [orgId, list]);
      from.address = '198.51.100.7';
      expect(await searchCrm({ ...ctx, orgRoleRaw: 'admin' })).toEqual([]);
      expect((await searchProjects({ ...ctx, orgRoleRaw: 'admin' })).some((r) => r.id === project)).toBe(
        true,
      );
      from.address = '203.0.113.9';
      await check('member,admin', true);
      from.address = null;
      await pool.query('update core.organization set metadata = null where id = $1', [orgId]);

      // With storage enabled, the session's old admin label cannot recreate a removed grant.
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crm,projects');
      await check('member,admin', false);
      await pool.query(
        `insert into core.member_roles(org_id,user_id,app,template,scopes)
        values ($1,$2,'crm','crm.admin','{}'),($1,$2,'projects','projects.admin','{"project":"all"}')`,
        [orgId, userId],
      );
      await check('member,admin', true);
      await pool.query(
        `update core.member_roles set scopes='{"project":[]}' where org_id=$1 and app='projects'`,
        [orgId],
      );
      expect((await searchProjects({ ...ctx, orgRoleRaw: 'admin' })).some((r) => r.id === project)).toBe(
        false,
      );
      await pool.query('delete from core.member_roles where org_id=$1', [orgId]);
      await check('member,admin', false);

      const roleId = randomUUID(),
        groupId = randomUUID(),
        itemId = randomUUID();
      await pool.query("update crm.boards set privacy='main' where id=$1", [board]);
      await pool.query("update crm.workspaces set kind='open' where id=$1", [workspace]);
      await pool.query(
        "insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Hidden group','1')",
        [groupId, orgId, board],
      );
      await pool.query(
        `insert into crm.items(id,org_id,board_id,group_id,name,position,"values")
        values($1,$2,$3,$4,'Zqx item','1','{"cost":"private-amount"}')`,
        [itemId, orgId, board, groupId],
      );
      await pool.query("insert into core.roles(id,org_id,app,label) values ($1,$2,'crm','CRM search')", [
        roleId,
        orgId,
      ]);
      await pool.query(
        "insert into core.role_permissions(role_id,permission) values ($1,'crm.boards.read'),($1,'crm.items.read')",
        [roleId],
      );
      await pool.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'crm',$3)", [
        orgId,
        userId,
        roleId,
      ]);
      const records = async () =>
        (await searchCrm({ ...ctx, orgRoleRaw: 'admin' })).filter((r) => r.id === board || r.id === itemId);
      // A custom role cannot inherit admin or implicit workspace access from the old session.
      expect(await records()).toEqual([]);
      await pool.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        orgId,
        board,
        userId,
      ]);
      expect((await records()).map((r) => r.id)).toEqual([board, itemId]);
      await pool.query(
        "delete from core.role_permissions where role_id=$1 and permission='crm.boards.read'",
        [roleId],
      );
      const itemOnly = await records();
      expect(itemOnly).toMatchObject([{ id: itemId, subtitle: null }]);
      expect(JSON.stringify(itemOnly)).not.toMatch(/Hidden group|Zqx board|private-amount/);
      await pool.query("update core.role_permissions set permission='crm.boards.read' where role_id=$1", [
        roleId,
      ]);
      expect((await records()).map((r) => r.id)).toEqual([board]);
    } finally {
      from.address = null;
      vi.unstubAllEnvs();
      await pool.query('ROLLBACK');
      await pool.end();
    }
  },
);

test.skipIf(!connectionString)('warehouse text keys stay paired to clients on each grant', async () => {
  // Dynamic imports can outlast pg's default idle timeout. Keep the transaction on the same connection.
  const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
  const orgId = randomUUID(),
    userId = randomUUID();
  try {
    await pool.query('BEGIN');
    await pool.query("insert into core.organization(id,name,slug,created_at) values ($1,'Test',$2,now())", [
      orgId,
      orgId,
    ]);
    await pool.query(
      'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
      [userId, 'Reader', userId + '@example.test'],
    );
    await pool.query(
      "insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,'member',now())",
      [randomUUID(), orgId, userId],
    );
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    const { sourceAccess } = await import('../permissions');
    const { NAMES } = await import('@kitstak/permissions/apps/wms');
    const { VIEW_ORDERS } = await import('@/server/wms-access');
    const { sql } = await import('drizzle-orm');
    const ctx = { db: createPgDb(pool), orgId, userId, orgRoleRaw: 'member' } as SearchContext;
    const read = async () => {
      const { where } = await sourceAccess(ctx, 'wms', [], new Set(['A', 'B']));
      const result = await ctx.db.execute(sql`select warehouse,client from
          (values ('A','X'), ('A','Y'),('B','X'),('B','Y'),('A',null)) as o(warehouse,client)
          where ${where(NAMES[VIEW_ORDERS]!, { warehouse: sql`o.warehouse`, client: sql`o.client` })}
          order by warehouse`);
      return result.rows;
    };
    expect(await read()).toEqual([]);
    await pool.query(
      `insert into core.member_roles(org_id,user_id,app,template,scopes) values
      ($1,$2,'wms','wms.admin','{"warehouse":["A"],"client":["X"]}'),
      ($1,$2,'wms','wms.operator','{"warehouse":["B"],"client":["Y"]}')`,
      [orgId, userId],
    );
    expect(await read()).toEqual([
      { warehouse: 'A', client: 'X' },
      { warehouse: 'B', client: 'Y' },
    ]);
    await pool.query(`update core.member_roles set scopes='{"client":"all"}' where org_id=$1`, [orgId]);
    const incomplete = await sourceAccess(ctx, 'wms', [], new Set(['A', 'B']));
    expect(incomplete.check(NAMES[VIEW_ORDERS])).toBe(false);
    expect(
      (
        await ctx.db.execute(
          sql`select 1 where ${incomplete.where(NAMES[VIEW_ORDERS]!, { client: sql`'X'` })}`,
        )
      ).rows,
    ).toEqual([]);
    await pool.query("update core.member_roles set scopes='{}' where org_id=$1", [orgId]);
    expect(await read()).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await pool.query('ROLLBACK');
    await pool.end();
  }
});

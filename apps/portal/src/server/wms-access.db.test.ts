import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import { NAMES } from '@kitstak/permissions/apps/wms';
import type { SearchContext } from './search/context';
import { sourceAccess } from './search/permissions';
import { resolveWmsAccess, VIEW_CLIENTS } from './wms-access';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw Error('WMS client scope checks require PostgreSQL');

test.skipIf(!connectionString)(
  'Portal requires an assigned client in both WMS readers',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    try {
      await pool.query('begin');
      const {
        rows: [reader],
      } = await pool.query(`
      select p.user_id as "userId", m.organization_id as "orgId", uc.client_id as "clientId"
        from wms.user_profiles p
        join core.member m on m.user_id=p.user_id
        join core.wms_tenants t on t.org_id=m.organization_id and t.schema_name='wms'
        join wms.users u on u.id=p.user_id::text and u.is_active
        join wms.user_clients uc on uc.user_id=u.id
       where not p.all_clients and not p.is_api_user
         and not exists(select from core.member_roles r where r.org_id=t.org_id and r.user_id=p.user_id and r.app='wms')
       order by p.user_id, uc.client_id limit 1`);
      expect(reader, 'Seed a restricted WMS user with a linked customer').toBeDefined();
      const { orgId, userId, clientId } = reader;
      const db = createPgDb(pool);
      const ctx = { orgId, userId, db, orgRoleRaw: 'member' } as SearchContext;
      const permission = NAMES[VIEW_CLIENTS]!;
      const client = sql`v.client_id`;
      const visible = async (core: boolean) => {
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', core ? 'wms' : '');
        const profile = await resolveWmsAccess(ctx, 'wms');
        if (!profile) throw Error('Expected an active WMS profile');
        const grants = await sourceAccess(ctx, 'wms', [], new Set(['warehouse']));
        expect(grants.active).toBe(core);
        const result = await db.execute(sql`
        select v.client_id from (values (${clientId}::text),(${randomUUID()}::text),(null)) v(client_id)
        where ${profile.clients(client)} and ${grants.where(permission, { client })}`);
        return result.rows.map((r) => r.client_id);
      };
      // A broad Core grant must not expand the profile's own customer list.
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'wms','wms.admin',$3)",
        [orgId, userId, { warehouse: 'all', client: 'all' }],
      );
      for (const core of [false, true]) expect(await visible(core)).toEqual([clientId]);
      await pool.query('delete from wms.user_clients where user_id=$1', [userId]);
      for (const core of [false, true]) expect(await visible(core)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await pool.query('rollback');
      await pool.end();
    }
  },
  120000,
);

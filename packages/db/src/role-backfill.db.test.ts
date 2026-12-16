import { describe, it, expect } from 'vitest';
import { backfill, configureRoleBootstrap } from '../scripts/role-backfill';
import { loadAssignments, ROLE_APPS } from './member-roles';
import { wmsSchemaNameForOrg } from './wms-tenants';
import { coveringAssignments, effectivePermissions, fieldDenies } from '@kitstak/permissions/effective';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from './programs/test-support';

const ready = await databaseReady([
  'core.roles',
  'core.member_roles',
  'core.role_permissions',
  'core.role_cutover',
]);

describe.skipIf(!ready)('PR-4 membership migration', () => {
  it('T-08 refuses ownerless Core cutovers and readiness despite a prior marker', async () => {
    const org = await createTestOrg('pr4-owner');
    const { orgId, userId } = org;
    const migrate = (mode: string) => backfill(TEST_DATABASE_URL, orgId, 'core', mode);
    try {
      for (const role of ['admin', 'deactivated:owner']) {
        await org.query('update core.member set role=$1 where organization_id=$2 and user_id=$3', [
          role,
          orgId,
          userId,
        ]);
        await expect(migrate('rehearse')).rejects.toThrow('active Core owner');
        await expect(migrate('apply')).rejects.toThrow('active Core owner');
        expect(await org.query('select 1 from core.role_cutover where org_id=$1', [orgId])).toEqual([]);
        expect(await org.query('select 1 from core.member_roles where org_id=$1', [orgId])).toEqual([]);
      }
      // Simulate a marker from before the preflight. The global ready operation
      // is read-only. Never activate or deactivate a shared test database.
      await org.query("update core.member set role='owner, DEACTIVATED:member' where organization_id=$1", [
        orgId,
      ]);
      await org.query("insert into core.role_cutover (org_id,app) values ($1,'core')", [orgId]);
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template) values ($1,$2,'core','core.owner')",
        [orgId, userId],
      );
      const check = () => configureRoleBootstrap(TEST_DATABASE_URL, 'core', 'ready');
      await expect(check()).rejects.toThrow('active Core owner');
      // A finite scope must not count even when the member becomes active.
      await org.query("delete from core.role_cutover where org_id=$1 and app='core'", [orgId]);
      await org.query(`update core.member_roles set scopes='{"site":["one"]}'::jsonb where org_id=$1`, [
        orgId,
      ]);
      await org.query("update core.member set role='owner' where organization_id=$1", [orgId]);
      await org.query("insert into core.role_cutover (org_id,app) values ($1,'core')", [orgId]);
      await expect(check()).rejects.toThrow('active Core owner');
    } finally {
      await org.destroy();
    }
  }, 90_000);

  it('uses a frozen membership and undoes only its own unchanged assignments', async () => {
    const org = await createTestOrg('pr4');
    try {
      const userId = await org.addUser('viewer,member');
      const inactive = await org.addUser('deactivated:admin');
      const migrate = (mode: string, digest?: string) =>
        backfill(TEST_DATABASE_URL, org.orgId, 'core', mode, digest);
      const read = (id: string) => loadAssignments(org.db, { orgId: org.orgId, userId: id, app: 'core' });
      expect(await migrate('rehearse')).toMatchObject({ members: 3, assignments: 4 });
      expect(await read(userId)).toEqual([]);
      const marker = async () => org.query('select app from core.role_cutover where org_id=$1', [org.orgId]);
      expect(await marker()).toEqual([]);
      const result = await migrate('apply');
      expect(await marker()).toEqual([{ app: 'core' }]);
      if (!('receipt' in result) || !result.receipt) throw new Error('Missing apply receipt');
      expect((await read(userId)).map((a) => a.role).sort()).toEqual(['core.member', 'core.viewer']);
      expect(await read(inactive)).toEqual([]);
      await org.query("update core.member set role='admin' where organization_id=$1 and user_id=$2", [
        org.orgId,
        inactive,
      ]);
      expect((await read(inactive)).map((a) => a.role)).toEqual(['core.admin']);
      await org.query(
        "update core.member set role='deactivated:admin' where organization_id=$1 and user_id=$2",
        [org.orgId, inactive],
      );
      expect(await read(inactive)).toEqual([]);
      await expect(migrate('apply')).rejects.toThrow('Existing Core roles');
      expect(await migrate('apply', result.receipt)).toEqual(result);
      await expect(migrate('apply', 'wrong')).rejects.toThrow('Wrong receipt');
      await expect(migrate('undo', 'wrong')).rejects.toThrow('Wrong receipt');
      expect(await read(userId)).toHaveLength(2);
      await migrate('undo', result.receipt);
      expect(await marker()).toEqual([]);
      expect(await read(userId)).toEqual([]);
      expect(await read(org.userId)).toEqual([]);
      await org.addUser('unrecognized');
      await expect(migrate('apply')).rejects.toThrow('Unrecognized membership');
      expect(await read(userId)).toEqual([]);
    } finally {
      await org.destroy();
    }
  }, 90_000);
  it('T-08 preserves WMS admin identity, client scope and field denies without duplicating grants', async () => {
    const org = await createTestOrg('pr4-admin');
    const { orgId, userId, pool } = org;
    const schema = wmsSchemaNameForOrg(orgId);
    const migrate = (mode: string, receipt?: string) =>
      backfill(TEST_DATABASE_URL, orgId, 'wms', mode, receipt);
    const read = () => loadAssignments(org.db, { orgId, userId, app: 'wms' });
    try {
      await pool.query(`create schema ${schema};
        create table ${schema}.user_profiles(user_id uuid,legacy_role text,all_clients boolean);
        create table ${schema}.users(id uuid,is_active boolean);
        create table ${schema}.user_warehouses(user_id uuid,warehouse_id text);
        create table ${schema}.user_clients(user_id uuid,client_id text);
        create table ${schema}.user_roles(user_id uuid,role_id text);
        create table ${schema}.roles(id text,restrictions text[]);
        create table ${schema}.role_permissions(role_id text,permission text);
        insert into ${schema}.roles values('restricted',array['carrier_cost','carrier_account_data'])`);
      await pool.query("insert into core.wms_tenants(org_id,schema_name,status) values ($1,$2,'active')", [
        orgId,
        schema,
      ]);
      await pool.query(`insert into ${schema}.user_profiles values($1,'admin',false)`, [userId]);
      await pool.query(`insert into ${schema}.users values($1,true)`, [userId]);
      await pool.query(`insert into ${schema}.user_clients values($1,'client-a')`, [userId]);
      await pool.query(`insert into ${schema}.user_roles values($1,'restricted')`, [userId]);
      await expect(migrate('rehearse')).resolves.toMatchObject({ assignments: 2, custom: 1 });
      expect(await read()).toEqual([]);
      const result = await migrate('apply');
      if (!('receipt' in result) || !result.receipt) throw Error('Missing apply receipt');
      const rows = await read();
      const admin = rows.find((a) => a.role === 'wms.admin');
      expect(admin?.scopes).toEqual({ warehouse: 'all', client: ['client-a'] });
      expect(rows.find((a) => a.role.startsWith('custom:'))?.permissions).toEqual([]);
      const rights = (client: string) => ({
        assignments: coveringAssignments(rows, { warehouse: ['warehouse-a'], client: [client] }),
      });
      expect(effectivePermissions(rights('client-a'), 'wms')).toContain('wms.warehouse.create');
      expect(effectivePermissions(rights('client-b'), 'wms').size).toBe(0);
      expect([...fieldDenies(rights('client-a'), 'wms')].sort()).toEqual([
        'wms.carrier_account_data',
        'wms.carrier_cost',
      ]);
      expect(effectivePermissions({ assignments: rows.filter((a) => a !== admin) }, 'wms').size).toBe(0);
      await expect(migrate('apply', result.receipt)).resolves.toEqual(result);
      await migrate('undo', result.receipt);
      expect(await read()).toEqual([]);
    } finally {
      await pool.query(`drop schema if exists ${schema} cascade`);
      await org.destroy();
    }
  }, 120000);
});

// The frozen backfill resolves each app in TypeScript. Membership changes use the SQL
// trigger instead. Compare the resulting grants including scopes, denies and empty sets.
it.skipIf(!ready).each([
  ['none', 'none', 'none'],
  ['viewer', 'viewer', 'submitter'],
  ['lead', 'supervisor', 'submitter'],
])(
  'T-08 new and returning members match backfill with Crew %s, Pulse %s, Ledger %s',
  async (crew, pulse, ledger) => {
    const org = await createTestOrg('member-lifecycle');
    const { orgId, query, db } = org;
    const single = ['owner', 'admin', 'member', 'viewer', 'guest', 'warehouse', 'billing'];
    const roles = [
      ...single,
      ...single.flatMap((a) => single.filter((b) => a !== b).map((b) => a + ',' + b)),
    ];
    const grants = async (userId: string) =>
      (await loadAssignments(db, { orgId, userId })).sort((a, b) => a.role.localeCompare(b.role));
    try {
      await query('insert into crew.settings(org_id,default_member_role) values ($1,$2)', [orgId, crew]);
      await query('insert into pulse.settings(org_id,default_member_role) values ($1,$2)', [orgId, pulse]);
      await query("insert into ledger.settings(org_id,default_member_role,timezone) values ($1,$2,'UTC')", [
        orgId,
        ledger,
      ]);
      const existing = new Map<string, string>();
      for (const role of roles) existing.set(role, await org.addUser(role));
      for (const app of ROLE_APPS) await backfill(TEST_DATABASE_URL, orgId, app, 'apply');
      const expected = new Map<string, Awaited<ReturnType<typeof grants>>>();
      for (const [role, id] of existing) expected.set(role, await grants(id));
      expect(expected.get('owner')?.map((a) => a.role)).toContain('core.owner');
      for (const [i, role] of roles.entries()) {
        const id = await org.addUser(role);
        const change = (value: string) =>
          query('update core.member set role=$3 where organization_id=$1 and user_id=$2', [orgId, id, value]);
        expect(await grants(id), 'join ' + role).toEqual(expected.get(role));
        const next = roles[(i + 13) % roles.length]!;
        await change(next);
        expect(await grants(id), role + ' to ' + next).toEqual(expected.get(next));
        await change('deactivated:' + next);
        expect(await grants(id), 'suspend ' + next).toEqual([]);
        await change(role);
        expect(await grants(id), 'restore ' + role).toEqual(expected.get(role));
      }
    } finally {
      await org.destroy();
    }
  },
  120000,
);

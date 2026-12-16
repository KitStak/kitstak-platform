import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { databaseReady, TEST_DATABASE_URL } from './programs/test-support';

const ready = await databaseReady(['core.roles', 'core.member_roles', 'core.role_permissions']);

describe.skipIf(!ready)('App permission guards in an isolated schema', () => {
  it('applies all three readers and writers, rolls back only their policies and grants, then reapplies', async () => {
    const db = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    const schema = 'rollback_' + randomUUID().replaceAll('-', '');
    const execute = async (path: string) => {
      const sql = await readFile(new URL('../../../' + path, import.meta.url), 'utf8');
      await db.query(sql.replaceAll('core.', schema + '.'));
    };
    const files = {
      crew: ['0015_core_role_reads', '0016_core_role_templates', '0017_core_role_functions'],
      ledger: [
        '0024_core_role_reads',
        '0025_core_role_templates',
        '0026_core_bookkeeper_switch',
        '0027_core_role_functions',
      ],
      pulse: ['0026_core_role_reads', '0028_core_role_templates', '0031_core_role_functions'],
    };
    try {
      await db.query('BEGIN');
      await db.query('CREATE SCHEMA ' + schema);
      for (const signature of ['role_editor_admin(uuid,uuid)', 'role_enabled(uuid,text)']) {
        await db.query(
          'CREATE FUNCTION ' + schema + '.' + signature + " RETURNS boolean LANGUAGE sql AS 'SELECT false'",
        );
        await db.query('REVOKE EXECUTE ON FUNCTION ' + schema + '.' + signature + ' FROM PUBLIC');
      }
      for (const table of ['roles', 'member_roles', 'role_permissions']) {
        await db.query('CREATE TABLE ' + schema + '.' + table + ' (LIKE core.' + table + ')');
        await db.query('ALTER TABLE ' + schema + '.' + table + ' ENABLE ROW LEVEL SECURITY');
      }
      await db.query('CREATE POLICY unrelated ON ' + schema + '.roles FOR SELECT USING(false)');
      const inspect = async (enabled: boolean) => {
        const policies = await db.query('SELECT policyname FROM pg_policies WHERE schemaname=$1', [schema]);
        expect(policies.rows).toHaveLength(enabled ? 16 : 1);
        expect(policies.rows).toContainEqual({ policyname: 'unrelated' });
        for (const app of Object.keys(files)) {
          const functions = await db.query(
            'SELECT routine_name FROM information_schema.role_routine_grants WHERE routine_schema=$1 AND grantee=$2',
            [schema, app + '_app'],
          );
          expect(functions.rows).toHaveLength(enabled ? 2 : 0);
          const grants = await db.query(
            'SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema=$1 AND grantee=$2 ORDER BY table_name, privilege_type',
            [schema, app + '_app'],
          );
          expect(grants.rows.map((r) => r.table_name + '.' + r.privilege_type)).toEqual(
            enabled
              ? [
                  'member_roles.DELETE',
                  'member_roles.INSERT',
                  'member_roles.SELECT',
                  'role_permissions.SELECT',
                  'roles.SELECT',
                ]
              : [],
          );
        }
      };
      const apply = async () => {
        for (const [app, tags] of Object.entries(files))
          for (const tag of tags) await execute('apps/' + app + '/drizzle/' + tag + '.sql');
        await inspect(true);
      };
      await apply();
      await execute('deploy/core-roles/revert-app-guards.sql');
      await inspect(false);
      await apply();
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });
});

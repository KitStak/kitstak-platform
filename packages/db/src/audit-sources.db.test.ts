import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { databaseReady, TEST_DATABASE_URL } from './programs/test-support';

const ready = await databaseReady(['core.audit_events', 'core.wms_tenants']);
describe.skipIf(!ready)('tenant audit projections', () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  afterAll(async () => {
    await pool.end();
  });

  it('projects each activity exactly once without copying free text and rolls back with the source', async () => {
    const org = randomUUID(),
      subject = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(
        "insert into core.organization(id,name,slug,created_at) values ($1,'Synthetic',$2,now())",
        [org, org],
      );
      await client.query('savepoint changes');
      for (const schema of ['pm', 'crew', 'ledger', 'pulse']) {
        await client.query(
          `insert into ${schema}.activity(org_id,verb,entity_type,entity_id) values ($1,'task.created','task',$2)`,
          [org, subject],
        );
      }
      await client.query(
        "insert into crm.activity_log(org_id,action,after) values ($1,'item.value_changed',jsonb_build_object('private','sensitive'))",
        [org],
      );
      await client.query(
        "insert into crm.audit_log(org_id,action,target_type,target_id) values ($1,'sensitive text','private',$2),($1,'auth.forbidden','api',$2),($1,'api_token.authenticated','api_token',$2)",
        [org, subject],
      );
      await client.query(
        "insert into core.billing_audit_log(org_id,action,summary,actor_label) values ($1,'private','sensitive text','private')",
        [org],
      );
      const result = await client.query(
        "select * from core.audit_events where org_id=$1 and source in ('projects','pulse','ledger','crew','crm') or org_id=$1 and action='billing.recorded'",
        [org],
      );
      expect(result.rows.map((r) => r.source).sort()).toEqual([
        'core',
        'crew',
        'crm',
        'crm',
        'crm',
        'ledger',
        'projects',
        'pulse',
      ]);
      expect(
        result.rows.filter(
          (r) => r.action === 'activity.created' && r.entity_id === subject && r.entity_type === 'task',
        ),
      ).toHaveLength(4);
      expect(result.rows.some((r) => r.action === 'api_token.authenticated' && r.entity_id === subject)).toBe(
        true,
      );
      expect(result.rows).toContainEqual(
        expect.objectContaining({ source: 'crm', action: 'activity.updated' }),
      );
      expect(JSON.stringify(result.rows)).not.toMatch(/sensitive|private/);
      await client.query('rollback to changes');
      expect(
        (
          await client.query('select id from core.audit_events where org_id=$1 and entity_id=$2', [
            org,
            subject,
          ])
        ).rows,
      ).toEqual([]);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('records CRM token lifecycle once with the actual manager on revoke', async () => {
    const org = randomUUID(),
      owner = randomUUID(),
      manager = randomUUID(),
      token = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(
        "insert into core.organization(id,name,slug,created_at) values ($1,'Synthetic',$2,now())",
        [org, org],
      );
      await client.query(
        `insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,'Synthetic',$2,true,now(),now())`,
        [owner, owner + '@example.invalid'],
      );
      await client.query(
        "insert into crm.api_tokens(id,org_id,user_id,name,token_hash,token_prefix) values ($1,$2,$3,'private',$4,'test')",
        [token, org, owner, randomUUID()],
      );
      await client.query("select set_config('kitstak.crm_revoker',$1,true)", [manager]);
      for (let i = 0; i < 2; i++) {
        await client.query('update crm.api_tokens set revoked_at=now() where id=$1', [token]);
        await client.query(
          "insert into crm.audit_log(org_id,action,target_type,target_id) values ($1,'api_token.revoked','api_token',$2)",
          [org, token],
        );
      }
      const events = await client.query(
        'select actor_id,action from core.audit_events where org_id=$1 and entity_id=$2 order by action',
        [org, token],
      );
      expect(events.rows).toEqual([
        { actor_id: owner, action: 'api_token.created' },
        { actor_id: manager, action: 'api_token.revoked' },
      ]);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('installs both warehouse streams on activation and stops projecting while provisioning', async () => {
    const org = randomUUID(),
      schema = 'wms_' + org.replaceAll('-', '');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(
        "insert into core.organization(id,name,slug,created_at) values ($1,'Synthetic',$2,now())",
        [org, org],
      );
      await client.query(`create schema ${schema};
 create table ${schema}.audit_log (like wms.audit_log including defaults including identity);
 create table ${schema}.change_log (like wms.change_log including defaults including identity)`);
      await client.query("insert into core.wms_tenants(org_id,schema_name,status) values ($1,$2,'active')", [
        org,
        schema,
      ]);
      await client.query('select core.install_audit_sources($1)', [schema]);
      await client.query(
        `insert into ${schema}.audit_log(id,at,action,entity,entity_id) values ('1',now(),'auth.login','user','legacy'),('3',now(),'security.permission_denied','route','legacy'),('2',now(),'export','user','legacy')`,
      );
      const change = () =>
        client.query(
          `insert into ${schema}.change_log(id,at,type,message,source,entity_id,entity_type) values ($1,now(),'item.updated','private','ui','legacy','item')`,
          [randomUUID()],
        );
      await change();
      await client.query("update core.wms_tenants set status='provisioning' where org_id=$1", [org]);
      await change();
      const rows = (
        await client.query(
          "select action from core.audit_events where org_id=$1 and source='wms' order by action",
          [org],
        )
      ).rows;
      expect(rows).toEqual([{ action: 'activity.updated' }, { action: 'security.recorded' }]);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});

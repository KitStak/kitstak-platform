/** CI only. Rehearse provisioning and service queries together, then discard all grants and data. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { tenantSettings } from '@kitstak/db/tenant-settings';

const url = new URL(process.env.DATABASE_URL ?? '');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/kitstak');
assert.equal(url.search, '');
const client = new pg.Client({ connectionString: url.href });
const apps = ['portal', 'projects', 'crm', 'pulse', 'ledger', 'crew', 'wms'] as const;
const seed = {
  portal: ['core.customers', 'org_id,code,name', "$1,'org-test','Probe'"],
  projects: ['pm.projects', 'org_id,key,name,position', "$1,'QA1','Probe',1"],
  crm: ['crm.workspaces', 'org_id,name,position', "$1,'Probe',1"],
  pulse: ['pulse.settings', 'org_id', '$1'],
  ledger: ['ledger.close_task_templates', 'org_id,title', "$1,'Probe'"],
  crew: ['crew.settings', 'org_id', '$1'],
} as const;
const actors = new Map<string, string>();
const schemas = new Map<string, string>();
const ids = [randomUUID(), randomUUID()];
const run = (sql: string, params: string[] = []) => client.query(sql, params);
async function denied(sql: string, params: string[]) {
  await run('savepoint denied');
  await assert.rejects(run(sql, params), { code: '42501' });
  await run('rollback to denied');
}

/** A future migration must classify a table before any service can use it. */
async function unclassifiedTable(runtime: string) {
  await run('savepoint unclassified');
  await run('create table crm.webhooks_test_quarantine(org_id uuid not null, memo text)');
  await run("insert into crm.webhooks_test_quarantine values ($1,'owned'),($2,'other')", ids);
  await run('alter table crm.webhooks_test_quarantine enable row level security');
  await run('savepoint without_preview_opt_in');
  await assert.rejects(client.query(runtime), { code: /^K4\d{3}$/ });
  await run('rollback to without_preview_opt_in');
  await run("set local kitstak.preview_quarantine='crm-149'");
  await client.query(runtime);
  await client.query(runtime);
  for (const [change, code] of [
    [
      'create table crm.zz_second_unknown(org_id uuid); alter table crm.zz_second_unknown enable row level security',
      /^K4\d{3}$/,
    ],
    [
      'alter table crm.webhooks_test_quarantine add foreign key (org_id) references core.organization(id)',
      /^K8\d{3}$/,
    ],
    [
      'create table crm.zz_inherited() inherits (crm.webhooks_test_quarantine); alter table crm.zz_inherited enable row level security',
      /^K8\d{3}$/,
    ],
    ['grant select on crm.webhooks_test_quarantine to kitstak_portal', /^K8\d{3}$/],
    ['grant select on crm.webhooks_test_quarantine to crm_app', /^K8\d{3}$/],
    ['grant update(memo) on crm.webhooks_test_quarantine to kitstak_crew', /^K8\d{3}$/],
    ['grant select(memo) on crm.webhooks_test_quarantine to kitstak_scoped', /^K8\d{3}$/],
    ['alter table crm.webhooks_test_quarantine disable row level security', /^K7\d{3}$/],
  ] as const) {
    await run('savepoint unsafe');
    await run(change);
    await assert.rejects(client.query(runtime), { code }, change);
    await run('rollback to unsafe');
  }

  const roles = [
    ...apps.map((app) => 'kitstak_' + app),
    'kitstak_auth',
    'kitstak_scoped',
    'crew_app',
    'ledger_app',
    'pulse_app',
    'crm_app',
    'pm_app',
  ];
  const leaks = await client.query(
    `select role_name from unnest($1::text[]) as roles(role_name)
     where has_table_privilege(role_name,'crm.webhooks_test_quarantine',
                               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        or has_any_column_privilege(role_name,'crm.webhooks_test_quarantine','SELECT, INSERT, UPDATE, REFERENCES')`,
    [roles],
  );
  assert.deepEqual(leaks.rows, []);

  // A later permissive policy and CRUD grant cannot relax a restrictive quarantine.
  await run('grant usage on schema crm to ' + roles.join(','));
  await run('create policy permissive_probe on crm.webhooks_test_quarantine using (true) with check (true)');
  await run('grant select,insert,update,delete on crm.webhooks_test_quarantine to public');
  for (const role of roles) {
    await run('savepoint check_quarantine');
    await run(`set local role ${role}`);
    await drizzle(client).execute(tenantSettings(ids[0]!));
    assert.equal((await run('select * from crm.webhooks_test_quarantine')).rowCount, 0, role);
    assert.equal((await run("update crm.webhooks_test_quarantine set memo='edited'")).rowCount, 0, role);
    assert.equal((await run('delete from crm.webhooks_test_quarantine')).rowCount, 0, role);
    await denied('insert into crm.webhooks_test_quarantine(org_id) values ($1)', [ids[0]!]);
    await run('rollback to check_quarantine');
  }
  await run('rollback to unclassified');
  console.log('Unclassified table quarantine, grant checks and RLS preflight passed');
}

async function portalSignup() {
  const actor = randomUUID(),
    session = randomUUID();
  await run('savepoint signup');
  await run(`insert into core."user"(id,name,email,updated_at) values ($1,'signup',$2,now())`, [
    actor,
    actor + '@example.invalid',
  ]);
  await run(
    `insert into core.session(id,user_id,expires_at,updated_at,token)
    values ($1,$2,now()+interval '1 hour',now(),$3)`,
    [session, actor, randomUUID()],
  );
  await run('set local session authorization kitstak_portal');
  await run('set local role kitstak_auth');
  const create = "select core.portal_first_workspace($1,'Signup probe',$2) as id";
  await denied(create, [session, actor]);
  await run("select set_config('core.actor_id',$1,true)", [actor]);
  await denied(create, [randomUUID(), actor]);
  const first = (await run(create, [session, actor])).rows[0].id;
  assert.equal((await run(create, [session, randomUUID()])).rows[0].id, first);
  assert.deepEqual((await run('select organization_id,role from core.member')).rows, [
    { organization_id: first, role: 'owner' },
  ]);
  assert.equal(
    (await run('select active_organization_id from core.session where id=$1', [session])).rows[0]
      .active_organization_id,
    first,
  );
  await run('rollback to signup');
}

async function main() {
  await client.connect();
  try {
    await run('begin');
    for (const id of ids) {
      await run(
        "insert into core.organization(id,name,slug,created_at) values($1,'service probe',$2,now())",
        [id, 'probe-' + id],
      );
      const actor = randomUUID();
      actors.set(id, actor);
      await run(
        `insert into core."user"(id,name,email,email_verified,created_at,updated_at)
        values($1,'probe',$2,true,now(),now())`,
        [actor, actor + '@example.invalid'],
      );
      await run(
        "insert into core.member(organization_id,user_id,role,created_at) values($1,$2,'owner',now())",
        [id, actor],
      );
      for (const [table, cols, values] of Object.values(seed))
        await run(`insert into ${table} (${cols}) values (${values})`, [id]);
      const schema = 'wms_' + id.replaceAll('-', '');
      schemas.set(id, schema);
      await run(
        `create schema ${schema}; create table ${schema}.user_profiles (like wms.user_profiles including defaults)`,
      );
      await run(`insert into ${schema}.user_profiles(user_id,legacy_role) values ($1,'admin')`, [id]);
      await run(
        "insert into core.wms_tenants(org_id,schema_name,status,provisioned_at) values($1,$2,'active',now())",
        [id, schema],
      );
    }
    for (const file of ['stage', 'runtime', 'bootstrap', 'lookups', 'work-queues', 'portal', 'wms']) {
      const body = readFileSync(
        new URL('../../../deploy/tenant-guards/' + file + '.sql', import.meta.url),
        'utf8',
      );
      if (file === 'runtime') await unclassifiedTable(body);
      await client.query(body);
      await client.query(body);
    }
    await portalSignup();
    for (const app of apps) {
      const role = 'kitstak_' + app;
      await run('savepoint service');
      await run(`set local session authorization ${role}`);
      assert.equal((await run('select current_user')).rows[0].current_user, role);
      const violations =
        await run(`select c.oid::regclass from pg_class c join pg_namespace n on c.relnamespace=n.oid
   where n.nspname in ('core','pm','crm','ledger','crew','pulse') and c.relkind in ('r','p')
   and exists (select from pg_attribute where attrelid=c.oid and attname in ('org_id','organization_id') and not attisdropped)
   and not row_security_active(c.oid)`);
      assert.deepEqual(violations.rows, []);
      for (const own of ids) {
        const other = ids.find((id) => id !== own)!;
        await run('savepoint auth');
        await run('set local role kitstak_auth');
        const members = 'select organization_id from core.member where organization_id in ($1,$2)';
        const orgs = 'select id from core.organization where id in ($1,$2)';
        assert.equal((await run(members, ids)).rowCount, 0);
        assert.equal((await run(orgs, ids)).rowCount, 0);
        await run("select set_config('core.actor_id',$1,true)", [actors.get(own)!]);
        assert.deepEqual((await run(members, ids)).rows, [{ organization_id: own }]);
        assert.deepEqual((await run(orgs, ids)).rows, [{ id: own }]);
        await denied("update core.member set role='admin' where organization_id=$1", [own]);
        await denied('delete from core.member where organization_id=$1', [other]);
        for (const table of ['team', 'team_member', 'invitation']) {
          await denied('select * from core.' + table + ' limit 1', []);
          await denied('delete from core.' + table + ' where false', []);
        }
        await run('rollback to auth');
        await run('savepoint workspace');
        assert.equal(
          (
            await run('select org_id from core.customers where org_id=any($1::uuid[])', [
              `{${ids.join(',')}}`,
            ])
          ).rowCount,
          0,
        );
        if (app === 'wms') {
          await run(
            "select core.scope_warehouse($1), set_config('search_path',quote_ident($1)||', public',true)",
            [schemas.get(own)!],
          );
          assert.deepEqual((await run('select user_id from user_profiles')).rows, [{ user_id: own }]);
          const mine = schemas.get(own) + '.user_profiles';
          const foreign = schemas.get(other) + '.user_profiles';
          assert.equal((await run('select * from ' + mine)).rowCount, 1);
          assert.equal((await run('select * from ' + foreign)).rowCount, 0);
          assert.equal((await run('update ' + foreign + ' set legacy_role=legacy_role')).rowCount, 0);
          assert.equal((await run('delete from ' + foreign)).rowCount, 0);
          await denied(`insert into ${foreign}(user_id,legacy_role) values($1,'admin')`, [own]);
        } else {
          await drizzle(client).execute(tenantSettings(own));
          const [table, cols, values] = seed[app];
          assert.deepEqual((await run(`select org_id from ${table} where org_id in ($1,$2)`, ids)).rows, [
            { org_id: own },
          ]);
          assert.equal((await run(`update ${table} set org_id=org_id where org_id=$1`, [own])).rowCount, 1);
          assert.equal((await run(`update ${table} set org_id=org_id where org_id=$1`, [other])).rowCount, 0);
          assert.equal((await run(`delete from ${table} where org_id=$1`, [other])).rowCount, 0);
          await denied(`update ${table} set org_id=$1 where org_id=$2`, [other, own]);
          await denied(`insert into ${table} (${cols}) values (${values})`, [other]);
        }
        assert.deepEqual((await run('select org_id from core.customers where org_id in ($1,$2)', ids)).rows, [
          { org_id: own },
        ]);
        for (const [sibling] of Object.values(seed)) {
          const readable = (
            await run("select has_table_privilege(current_user,$1,'select') as allowed", [sibling])
          ).rows[0].allowed;
          if (readable)
            assert.equal((await run(`select org_id from ${sibling} where org_id=$1`, [other])).rowCount, 0);
        }
        await run('rollback to workspace');
      }
      await run('rollback to service');
      console.log(role, 'passed bidirectional isolation checks');
    }
  } finally {
    await client.query('rollback').finally(() => client.end());
  }
}
void main();

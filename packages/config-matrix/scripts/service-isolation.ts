/** CI only. Rehearse provisioning and service queries together, then discard all grants and data. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { listAudit, writeAudit } from '@kitstak/db/audit';
import { tenantSettings } from '@kitstak/db/tenant-settings';
import { projectsRecovery } from '../../pm-bridge/src/recovery';
import { ledgerRecovery } from '../../ledger-bridge/src/recovery';
import { pulseRecovery } from '../../pulse-bridge/src/recovery';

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

async function auditIsolation(app: (typeof apps)[number], own: string, other: string) {
  const db = drizzle(client);
  const actor = actors.get(own)!;
  await run("select set_config('core.actor_id',$1,true)", [actor]);
  await writeAudit(db, {
    orgId: own,
    actorId: actor,
    source: app,
    action: 'auth.forbidden',
    entityType: 'organization',
    entityId: own,
  });
  const record = `insert into core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    values($1,$2,$3,$4,'organization',$1)`;
  await denied(record, [other, actor, app, 'auth.forbidden']);
  await denied(record, [own, actors.get(other)!, app, 'auth.forbidden']);
  await denied(record, [own, actor, 'core', 'auth.forbidden']);
  await denied(record, [own, actor, app, 'organization.update']);
  await denied('update core.audit_events set actor_id=null where org_id=$1', [own]);
  await denied('delete from core.audit_events where org_id=$1', [own]);
  if (app === 'portal') {
    const mine = await listAudit(db, { orgId: own, source: app, action: 'auth.forbidden' });
    assert.equal(mine.events.length, 1);
    assert.equal(mine.events[0]?.actorId, actor);
    assert.equal((await listAudit(db, { orgId: other })).events.length, 0);
  } else {
    await denied('select id from core.audit_events where org_id=$1', [own]);
  }
}

/** Preview holds projections from #376 (48e23cb4). Recreate the final schemas only, inside a savepoint. */
async function previewQuarantine(runtime: string) {
  await run('savepoint preview');
  // Rehearsal databases may have earlier grants. Begin with the staged roles as deployed.
  await run('revoke select,insert,update,delete on all tables in schema crm from crm_app');
  await run('revoke select,insert,update,delete on all tables in schema pm from pm_app');
  await run(`
    create table crm.workflow_activity (
      org_id uuid not null references core.organization(id) on delete cascade,
      kind text not null check (kind in ('invoice.paid.v1','shipment.confirmed.v1')),
      entity_id text not null, customer_id uuid not null,
      version bigint not null check (version >= 0), event_id uuid not null,
      occurred_at timestamptz not null, primary key(org_id,kind,entity_id), unique(org_id,event_id)
    );
    create index workflow_activity_account on crm.workflow_activity(org_id,customer_id,kind,occurred_at desc);
    create table pm.workflow_updates (
      org_id uuid not null references core.organization(id) on delete cascade,
      kind text not null check (kind in ('work_order.released.v1','inventory.received.v1','time_entry.approved.v1','invoice.paid.v1')),
      entity_id text not null, event_id uuid not null unique, occurred_at timestamptz not null,
      summary jsonb not null, primary key(org_id,kind,entity_id)
    );
    create index workflow_updates_recent on pm.workflow_updates(org_id,kind,occurred_at desc);
    create table ledger.retired_bridge_events (
      like ledger.bridge_events including defaults, primary key(id),
      foreign key(org_id) references core.organization(id) on delete cascade
    );
    revoke all on ledger.retired_bridge_events from public, ledger_app;
    create table ledger.workflow_reviews (
      org_id uuid not null references core.organization(id) on delete cascade,
      event_id uuid not null,
      kind text not null check (kind in ('production.completed.v1','inventory.received.v1','time_entry.approved.v1','shipment.confirmed.v1')),
      reference text not null, summary text not null, occurred_at timestamptz not null,
      primary key(org_id,event_id)
    );
    create index workflow_reviews_latest on ledger.workflow_reviews(org_id,kind,occurred_at desc);
    -- Ledger's default privileges supply UPDATE in addition to the explicit migration ACL.
    grant select, insert, update, delete on ledger.workflow_reviews to ledger_app;
    create policy ledger_org_isolation on ledger.workflow_reviews for all to ledger_app
      using (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid)
      with check (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid);
    create policy ledger_workflow_purge on ledger.workflow_reviews as restrictive for delete to ledger_app
      using (current_setting('ledger.allow_purge',true)='on');
    create policy ledger_workflow_immutable on ledger.workflow_reviews as restrictive for update to ledger_app
      using (false) with check (false);
    create policy ledger_workflow_review_insert on ledger.workflow_reviews as restrictive for insert to ledger_app
      with check (exists (select from core.event_outbox e join core.event_deliveries d
        on (d.org_id,d.event_id)=(e.org_id,e.id) where e.org_id=workflow_reviews.org_id
        and e.id=workflow_reviews.event_id and e.kind=workflow_reviews.kind
        and d.consumer='ledger' and d.processed_at is null and d.parked_at is null));
  `);
  const inserts = {
    'crm.workflow_activity':
      "values ($1,'invoice.paid.v1',gen_random_uuid()::text,gen_random_uuid(),1,gen_random_uuid(),now())",
    'pm.workflow_updates':
      "values ($1,'invoice.paid.v1',gen_random_uuid()::text,gen_random_uuid(),now(),'{}')",
    'ledger.workflow_reviews':
      "values ($1,gen_random_uuid(),'inventory.received.v1','probe','summary',now())",
    'ledger.retired_bridge_events': "(org_id,kind,target_id) values ($1,'crew_hours_approved','probe')",
  };
  for (const [table, values] of Object.entries(inserts)) {
    await run(`alter table ${table} enable row level security`);
    for (const id of ids) await run(`insert into ${table} ${values}`, [id]);
  }
  await run('savepoint without_preview_opt_in');
  await assert.rejects(client.query(runtime), { code: /^K4\d{3}$/ });
  await run('rollback to without_preview_opt_in');
  await run("set local kitstak.preview_quarantine='crm-149'");
  await client.query(runtime);
  await client.query(runtime);
  const escalations = await run(`select n.nspname,c.relname from pg_class c
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('crm','pm') and c.relkind in ('r','p')
      and has_table_privilege((n.nspname||'_app')::name,c.oid,'SELECT,INSERT,UPDATE,DELETE')`);
  assert.deepEqual(escalations.rows, []);
  for (const [change, code] of [
    [
      'create table crm.zz_unknown(org_id uuid); alter table crm.zz_unknown enable row level security',
      /^K4\d{3}$/,
    ],
    [
      'alter table crm.workflow_activity add foreign key (customer_id) references core.organization(id) not valid',
      /^K8\d{3}$/,
    ],
    ['alter table pm.workflow_updates drop constraint workflow_updates_org_id_fkey', /^K8\d{3}$/],
    ['alter table ledger.workflow_reviews add column extra text', /^KA\d{3}$/],
    [
      'create table crm.zz_inherited() inherits (crm.workflow_activity); alter table crm.zz_inherited enable row level security',
      /^K8\d{3}$/,
    ],
    ['grant select on crm.workflow_activity to kitstak_portal', /^K8\d{3}$/],
    ['grant select on crm.workflow_activity to crm_app', /^K8\d{3}$/],
    ['grant update(summary) on ledger.workflow_reviews to kitstak_crew', /^K8\d{3}$/],
    ['grant select(summary) on pm.workflow_updates to kitstak_scoped', /^K8\d{3}$/],
    ['grant select on ledger.retired_bridge_events to ledger_app', /^K8\d{3}$/],
    ['alter table crm.workflow_activity disable row level security', /^K7\d{3}$/],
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
  for (const table of Object.keys(inserts)) {
    const grants = await client.query(
      `select role_name, privilege from unnest($1::text[]) as roles(role_name)
       cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(privilege)
       where has_table_privilege(role_name,$2,privilege)
         or case when privilege in ('SELECT','INSERT','UPDATE','REFERENCES') then has_any_column_privilege(role_name,$2,privilege) else false end
       order by role_name, privilege`,
      [roles, table],
    );
    assert.deepEqual(grants.rows, [], table);
    await run(`create policy permissive_probe on ${table} using (true) with check (true)`);
    await run(`grant select,insert,update,delete on ${table} to public`);
  }
  await run('grant usage on schema crm,pm,ledger to ' + roles.join(','));
  for (const role of roles) {
    await run('savepoint check_quarantine');
    await run(`set local role ${role}`);
    await drizzle(client).execute(tenantSettings(ids[0]!));
    await run("set local ledger.allow_purge='on'");
    for (const [table, values] of Object.entries(inserts)) {
      const scope = role + ' ' + table;
      assert.equal((await run(`select * from ${table}`)).rowCount, 0, scope);
      assert.equal((await run(`update ${table} set org_id=org_id`)).rowCount, 0, scope);
      assert.equal((await run(`delete from ${table}`)).rowCount, 0, scope);
      await denied(`insert into ${table} ${values}`, [ids[0]!]);
    }
    await run('rollback to check_quarantine');
  }
  await run('rollback to preview');
  console.log('Preview quarantine passed for 4 tables and 14 roles, including the Ledger review grants');
}

// One parked row per workspace, inbox and action. Seeded before the guards go on.
const inboxes = [
  [
    projectsRecovery,
    "insert into pm.integration_events(org_id,id,source,kind,attempts,claimed_until) values($1,$2::uuid,'crm','record_status_changed',5,now()-interval '1 minute')",
  ],
  [
    ledgerRecovery,
    "insert into ledger.bridge_events(org_id,id,kind,target_id,attempts,parked_at,last_error) values($1,$2::uuid,'wms_bill_sent',$2::text,5,now(),'probe')",
  ],
  [
    pulseRecovery,
    "insert into pulse.bridge_events(org_id,id,kind,target_id,attempts,processed_at,last_error) values($1,$2::uuid,'pm_program_changed',$2::text,5,now(),'probe')",
  ],
] as const;
const parked = new Map<string, { retry: string; dismiss: string }>();
/** The generation of every parked row, read before the guards: the one a workspace's own screen would send. */
const generations = new Map<string, string>();

/**
 * EVT-04, F-155: Portal's own login can list, retry and dismiss a parked row of each older inbox
 * for the workspace it is scoped to, and reaches no row of the other workspace.
 */
async function portalRecovery(own: string, other: string) {
  const handle = drizzle(client);
  // The savepoint of the caller is the transaction: a nested begin would end the rehearsal.
  const db: Parameters<typeof projectsRecovery.list>[0] = {
    execute: (query) => handle.execute(query),
    transaction: (fn) => fn(db),
  };
  const actor = { orgId: own, userId: actors.get(own)! };
  for (const [inbox] of inboxes) {
    const mine = parked.get(own + inbox.consumer)!;
    const theirs = parked.get(other + inbox.consumer)!;
    const rows = await inbox.list(db, actor);
    assert.deepEqual(rows.map((row) => row.id).sort(), [mine.retry, mine.dismiss].sort(), inbox.consumer);
    const generation = (id: string) => generations.get(id)!;
    for (const row of rows) assert.equal(row.generation, generation(row.id), inbox.consumer);
    // Their real generation, so only the workspace scope can refuse.
    for (const id of [theirs.retry, theirs.dismiss]) {
      assert.equal(await inbox.retry(db, actor, id, generation(id)), false, inbox.consumer);
      assert.equal(await inbox.dismiss(db, actor, id, generation(id)), false, inbox.consumer);
    }
    assert.equal(await inbox.retry(db, actor, mine.retry, generation(mine.retry)), true, inbox.consumer);
    assert.equal(
      await inbox.dismiss(db, actor, mine.dismiss, generation(mine.dismiss)),
      true,
      inbox.consumer,
    );
    assert.deepEqual(await inbox.list(db, actor), [], inbox.consumer);
  }
  // Read as the owner: the other workspace's rows are the very versions that were seeded.
  await run('savepoint untouched');
  await run('reset session authorization');
  for (const [inbox] of inboxes) {
    const theirs = parked.get(other + inbox.consumer)!;
    const rows = await inbox.list(db, { orgId: other, userId: actors.get(other)! });
    assert.deepEqual(
      rows.map((row) => [row.id, row.generation]).sort(),
      [theirs.retry, theirs.dismiss].map((id) => [id, generations.get(id)!]).sort(),
      inbox.consumer,
    );
  }
  await run('rollback to untouched');
  // A row's own facts stay out of reach: Portal closes it, it does not rewrite it.
  await denied('update pm.integration_events set kind=kind where org_id=$1', [own]);
  assert.equal((await run('select 1 from core.event_recoveries where org_id=$1', [own])).rowCount, 6);
  assert.equal((await run('select 1 from core.event_recoveries where org_id=$1', [other])).rowCount, 0);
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
      for (const [inbox, insert] of inboxes) {
        const rows = { retry: randomUUID(), dismiss: randomUUID() };
        parked.set(id + inbox.consumer, rows);
        for (const row of Object.values(rows)) {
          await run(insert, [id, row]);
          const table = insert.slice('insert into '.length, insert.indexOf('('));
          const seeded = await run(`select xmin::text as generation from ${table} where id=$1`, [row]);
          generations.set(row, seeded.rows[0].generation);
        }
      }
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
      if (file === 'runtime') await previewQuarantine(body);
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
      // LIFE-06, SL-6: no service login deletes an organization, its own included.
      for (const id of ids) await denied('delete from core.organization where id=$1', [id]);
      await denied('truncate core.organization cascade', []);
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
        if (app === 'portal') await portalRecovery(own, other);
        await auditIsolation(app, own, other);
        await run('rollback to workspace');
      }
      await run('rollback to service');
      console.log(role, 'passed bidirectional isolation and audit checks');
    }
  } finally {
    await client.query('rollback').finally(() => client.end());
  }
}
void main();

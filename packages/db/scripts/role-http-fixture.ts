// Prepare ONE fresh CI clone for ONE app. Discard the clone on any error, including
// a partial cutover (backfill commits one organization at a time).
import { recordFixtures } from './record-http-fixture';
import { crewRecords } from './crew-http-fixture';
import { ledgerRecords } from './ledger-http-fixture';
import { pulseHttpFixture } from './pulse-http-fixture';
import { deepStrictEqual, ok } from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { PoolClient } from 'pg';
import { createPgPool } from '../src/client-pg';
import { isUuid } from '../src/programs/executor';
import { ENTITLEMENT_MODULES } from '../src/schema/core/billing';
import { backfill, configureRoleBootstrap } from './role-backfill';

// Only fixed labels reach CI logs. SQL errors and replay assertions can include row data.
let phase = 'checking CI configuration';
const northwind = '0c4a7d2e-5b1f-4e8a-9d3c-6f2b8a1e4c70';

// Match all eight demo sessions used in the workspace comparisons. Verify both
// the original membership and the reader's actual template after cutover.
const workspaceRoles = {
  maya: 'owner',
  daniel: 'admin',
  sofia: 'member',
  liam: 'member',
  hannah: 'member',
  ethan: 'member',
  aisha: 'viewer',
  lucas: 'guest',
} as const;

async function verifyWorkspaceRoles(connection: string, products: readonly string[]) {
  const pool = createPgPool(connection, { max: 1 });
  try {
    const aliases = Object.keys(workspaceRoles);
    const result = await pool.query(
      `select u.email, m.role,
         not exists (
           select from unnest($3::text[]) as expected(product)
           where not (
             select count(*)=1 and count(*) filter (
               where r.template=product||'.'||m.role and r.role_id is null
                 and r.scopes=case when product='projects'
                   then '{"project":"all"}'::jsonb else '{}'::jsonb end
             )=1
             from core.member_roles r
             where r.org_id=m.organization_id and r.user_id=m.user_id and r.app=product
           )
         ) as ready
       from core.member m join core."user" u on u.id=m.user_id
       where m.organization_id=$1 and u.email=any($2::text[])`,
      [northwind, aliases.map((alias) => alias + '@northwind-robotics.example'), products],
    );
    ok(result.rowCount === aliases.length, 'Incomplete workspace fixture');
    for (const [alias, role] of Object.entries(workspaceRoles)) {
      const row = result.rows.find((r) => r.email === alias + '@northwind-robotics.example');
      ok(row?.role === role && row.ready, 'Unexpected workspace membership or role assignment');
    }
  } finally {
    await pool.end();
  }
}

const accounts = {
  finance: ['finance@kitstak.io', 'Grace', 'Whitmore', 'viewer', 'viewer'],
  manager: ['ops.manager@kitstak.io', 'Renata', 'Alvarez', 'member', 'manager'],
  extraOperator: ['t.nguyen@kitstak.io', 'Thao', 'Nguyen', 'member', 'operator'],
  client: ['marcus@novaforge.io', 'Marcus', 'Oyelaran', 'warehouse', 'viewer'],
  admin: ['admin@kitstak.io', 'Mike', 'Lunsford', 'owner', 'admin'],
  viewer: ['cs.team@kitstak.io', 'Evan', 'Brooks', 'viewer', 'viewer'],
  operator: ['j.okafor@kitstak.io', 'Jonah', 'Okafor', 'member', 'operator'],
} as const;

export type DemoLogin = typeof demoLogin;
async function demoLogin(c: PoolClient, maya: string, account: keyof typeof accounts, alias: string) {
  // Only the stock demo tenant. Reuse the synthetic CRM credential inside Postgres.
  const { rows } = await c.query<{ id: string }>(
    `select u.id from core."user" u
    join core.member m on m.user_id=u.id and m.role=$4
    join core.organization o on o.id=m.organization_id and o.slug='kitstak'
    join core.wms_tenants t on t.org_id=o.id and t.schema_name='wms' and t.status='active'
    join wms.users w on w.id=u.id::text and w.email=u.email and w.is_active
    join wms.user_profiles p on p.user_id=u.id and p.legacy_role=$5
    where u.email=$1 and w.first_name=$2 and w.last_name=$3`,
    [...accounts[account]],
  );
  const id = rows[0]?.id;
  ok(id && rows.length === 1, 'Expected a seeded demo user');
  const changed = await c.query(
    `update core.account target set password=demo.password
    from core.account demo where demo.user_id=$1 and demo.account_id=demo.user_id::text
    and demo.provider_id='credential' and demo.password is not null
    and target.user_id=$2 and target.account_id=target.user_id::text and target.provider_id='credential'`,
    [maya, id],
  );
  ok(changed.rowCount === 1, 'Missing demo credentials');
  const email = alias + '@example.test';
  const coreUpdate = await c.query('update core."user" set email=$1 where id=$2', [email, id]);
  const wmsUpdate = await c.query('update wms.users set email=$1 where id=$2', [email, id]);
  ok(coreUpdate.rowCount === 1 && wmsUpdate.rowCount === 1, 'Missing demo alias');
  return id;
}

// Select the same live rows from both clones. Never export a name, login or credential.
async function fixtureIds(
  c: PoolClient,
  app: string,
  maya: string,
  lucas: string,
): Promise<Record<string, string>> {
  async function first(sql: string, values: string[]) {
    const { rows } = await c.query<{ id: string }>(sql + ' order by 1 limit 1', values);
    const id = rows[0]?.id;
    ok(isUuid(id), 'Missing record for HTTP smoke check');
    return id;
  }
  switch (app) {
    case 'portal':
      return {};
    case 'crm':
      return {
        boardId: await first(
          `select b.id from crm.boards b
      where b.privacy='main' and exists(select from crm.workspaces w where w.id=b.workspace_id and w.kind='open') and b.org_id=$1 and b.deleted_at is null and b.archived_at is null
      and exists(select from crm.items i where i.board_id=b.id and i.org_id=b.org_id and i.deleted_at is null and i.archived_at is null and i.parent_item_id is null)
      and exists(select from crm.board_members m where m.board_id=b.id and m.user_id=$2)
      and not exists(select from crm.board_members m where m.board_id=b.id and m.user_id=$3)`,
          [northwind, maya, lucas],
        ),
      };
    case 'projects':
      return {
        projectId: await first(
          `select p.id from pm.projects p
      where p.org_id=$1 and p.kind='project' and p.visibility='org' and p.status='active' and not p.is_template
      and p.deleted_at is null and p.archived_at is null and p.owner_id is distinct from $3
      and exists(select from pm.tasks t where t.org_id=p.org_id and t.project_id=p.id and t.deleted_at is null and t.kind='task' and t.parent_task_id is null)
      and exists(select from pm.project_members m where m.project_id=p.id and m.user_id=$2)
      and not exists(select from pm.project_members m where m.project_id=p.id and m.user_id=$3)`,
          [northwind, maya, lucas],
        ),
      };
    case 'pulse':
      return pulseHttpFixture(c, northwind);
    case 'ledger':
      return ledgerRecords(c, maya, demoLogin);
    case 'crew':
      return crewRecords(c, maya, demoLogin);
    case 'wms': {
      const owner = await demoLogin(c, maya, 'admin', 'warehouse-owner');
      const viewer = await demoLogin(c, maya, 'viewer', 'warehouse-viewer');
      await demoLogin(c, maya, 'manager', 'warehouse-manager');
      await demoLogin(c, maya, 'operator', 'warehouse-operator');
      await demoLogin(c, maya, 'client', 'warehouse-client');
      const warehouse = (visible: boolean) =>
        first(
          `select w.id from wms.warehouses w
        join wms.user_warehouses a on a.warehouse_id=w.id and a.user_id=$1
        where w.is_active and (exists(select from wms.user_warehouses b
        where b.warehouse_id=w.id and b.user_id=$2))=$3`,
          [owner, viewer, String(visible)],
        );
      return { warehouseId: await warehouse(true), hiddenWarehouseId: await warehouse(false) };
    }
    default:
      throw new Error('Unknown app');
  }
}

async function prepare(c: PoolClient, database: string, app: string) {
  await c.query('begin');
  try {
    phase = 'checking the clone and role flags';
    const fresh = await c.query(
      `select 1 where current_database()=$1
      and not exists(select from core.role_bootstrap)
      and not exists(select from core.role_cutover)
      and not exists(select from core.member_roles)
      and not exists(select from core.roles)`,
      [database],
    );
    ok(fresh.rowCount === 1, 'Expected an untouched role comparison clone');
    phase = 'checking seed organizations';
    const { rows: orgs } = await c.query<{ id: string; slug: string }>(
      'select id,slug from core.organization order by slug',
    );
    deepStrictEqual(
      orgs.map((o) => o.slug).filter((slug) => slug !== 'ledger-only'),
      ['crew-only', 'kitstak', 'northwind-robotics'],
    );
    phase = 'checking Northwind identities';
    const people = await c.query<{ id: string; role: string }>(
      `select u.id,m.role from core."user" u
      join core.member m on m.user_id=u.id join core.organization o on o.id=m.organization_id
      where o.id=$1 and o.slug='northwind-robotics' and o.metadata::jsonb->>'demo'='true'
      and ((u.email='maya@northwind-robotics.example' and u.name='Maya Chen' and m.role='owner')
      or (u.email='lucas@northwind-robotics.example' and u.name='Lucas Silva' and m.role='guest'))`,
      [northwind],
    );
    const maya = people.rows.find((p) => p.role === 'owner')?.id;
    const lucas = people.rows.find((p) => p.role === 'guest')?.id;
    ok(maya && lucas && people.rowCount === 2, 'Expected Northwind CRM seed identities');
    phase = 'setting demo accounts';
    const ids = await fixtureIds(c, app, maya, lucas);
    await recordFixtures(c, app, northwind, lucas, ids);
    if (app === 'crew') {
      const admin = await c.query(
        `insert into crew.member_roles(org_id,user_id,role)
        select m.organization_id,u.id,'admin' from core.member m join core."user" u on u.id=m.user_id
        where m.organization_id=$1 and u.email='hannah@northwind-robotics.example' and m.role='member'
        and not exists(select from crew.member_roles r where r.org_id=m.organization_id and r.user_id=u.id)`,
        [northwind],
      );
      ok(admin.rowCount === 1, 'Expected one synthetic administrator');
    }
    if (app === 'ledger')
      await c.query(
        `insert into ledger.member_roles(org_id,user_id,role)
      values ($1,$2,'owner'),($1,$3,'submitter') on conflict(org_id,user_id)
      do update set role=excluded.role, can_approve_bills=false,sees_balances=false`,
        [northwind, maya, lucas],
      );

    // Portal is included in Core. The six metered products all get the same plan.
    phase = 'setting plan entitlements';
    const plan = await c.query(
      `insert into core.entitlements(id,org_id,module,status,source,seats)
      select md5('role-http:'||o.id::text||':'||product)::uuid,o.id,product,'active','manual',1000
      from core.organization o cross join unnest($1::text[]) modules(product)
      on conflict(org_id,module) do update set status='active',source='manual',seats=excluded.seats,
      current_period_end=null,revoked_at=null,stripe_subscription_id=null,stripe_price_id=null`,
      [ENTITLEMENT_MODULES],
    );
    ok(plan.rowCount === orgs.length * ENTITLEMENT_MODULES.length, 'Incomplete CI plan');
    await c.query('update core.capability_settings set enabled=true where not enabled');
    await c.query('commit');
    return { orgs, ids };
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}

async function main() {
  const app = process.argv[2];
  ok(
    process.argv.length === 3 && app && ['portal', ...ENTITLEMENT_MODULES].includes(app),
    'Specify one HTTP app',
  );
  ok(process.env.CI === 'true' && process.env.NODE_ENV !== 'production', 'Disposable CI only');
  ok(!process.env.KITSTAK_CORE_ROLE_APPS?.trim(), 'Enable readers only after fixture preparation');
  const connection = process.env.DATABASE_URL;
  ok(connection && URL.canParse(connection), 'Expected a local comparison DATABASE_URL');
  const url = new URL(connection);
  ok(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      ['5432', '5544'].includes(url.port) &&
      !url.search &&
      !url.hash &&
      ['/kitstak_http_base', '/kitstak_http_next'].includes(url.pathname),
    'Refusing non-fixture database',
  );
  const database = url.pathname.slice(1);
  phase = 'connecting to the clone';
  const path = process.env.T08_FIXTURE_PATH;
  ok(path && isAbsolute(path), 'Expected an absolute temporary fixture path');
  const pool = createPgPool(connection, { max: 1 });
  let prepared;
  try {
    const c = await pool.connect();
    try {
      prepared = await prepare(c, database, app);
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
  const { orgs, ids } = prepared;
  const activate = database === 'kitstak_http_next' ? (app === 'portal' ? ['core'] : ['core', app]) : [];
  for (const product of activate) {
    for (const org of orgs) {
      phase = 'applying ' + product + ' backfill';
      const result = await backfill(connection, org.id, product, 'apply');
      ok('receipt' in result && result.receipt, 'Backfill did not return a receipt');
      phase = 'replaying ' + product + ' backfill';
      deepStrictEqual(await backfill(connection, org.id, product, 'apply', result.receipt), result);
    }
    phase = 'activating ' + product + ' bootstrap';
    await configureRoleBootstrap(connection, product, 'activate');
    await configureRoleBootstrap(connection, product, 'ready');
  }
  if (['portal', 'crm', 'projects'].includes(app)) {
    phase = 'verifying workspace roles';
    await verifyWorkspaceRoles(connection, activate);
  }
  phase = 'writing fixture IDs';
  await writeFile(path, JSON.stringify(ids), { flag: 'wx', mode: 0o600 });
  console.log(
    JSON.stringify({
      app,
      database,
      organizations: orgs.length,
      modules: ENTITLEMENT_MODULES,
      ready: activate,
    }),
  );
}
void main().catch(() => {
  console.error('HTTP fixture failed while ' + phase);
  process.exitCode = 1;
});

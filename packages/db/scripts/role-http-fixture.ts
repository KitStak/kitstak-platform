// Prepare ONE fresh CI clone for ONE app. Discard the clone on any error, including
// a partial cutover (backfill commits one organization at a time).
import { deepStrictEqual, ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { createPgPool } from '../src/client-pg';
import { ENTITLEMENT_MODULES } from '../src/schema/core/billing';
import { backfill, configureRoleBootstrap } from './role-backfill';

// Only fixed labels reach CI logs. SQL errors and replay assertions can include row data.
let phase = 'checking CI configuration';
const northwind = '0c4a7d2e-5b1f-4e8a-9d3c-6f2b8a1e4c70';

async function warehouseLogin(c: PoolClient, maya: string) {
  // Only the stock warehouse admin in the demo tenant. Reuse the synthetic CRM
  // fixture credential inside Postgres. No credential material leaves the clone.
  const { rows } = await c.query<{ id: string }>(`select u.id from core."user" u
    join core.member m on m.user_id=u.id and m.role='owner'
    join core.organization o on o.id=m.organization_id and o.slug='kitstak'
    join core.wms_tenants t on t.org_id=o.id and t.schema_name='wms' and t.status='active'
    join wms.users w on w.id=u.id::text and w.email=u.email and w.is_active
    join wms.user_profiles p on p.user_id=u.id and p.legacy_role='admin'
    where u.email='admin@kitstak.io' and w.first_name='Mike' and w.last_name='Lunsford'`);
  const admin = rows[0]?.id;
  ok(admin && rows.length === 1, 'Expected the seeded warehouse admin');
  const changed = await c.query(
    `update core.account target set password=demo.password
    from core.account demo where demo.user_id=$1 and demo.account_id=demo.user_id::text
    and demo.provider_id='credential' and demo.password is not null
    and target.user_id=$2 and target.provider_id='credential'`,
    [maya, admin],
  );
  ok(changed.rowCount === 1, 'Missing demo credentials');
  const email = 'warehouse-owner@example.test';
  await c.query('update core."user" set email=$1 where id=$2', [email, admin]);
  await c.query('update wms.users set email=$1 where id=$2', [email, admin]);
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
    if (app === 'wms') await warehouseLogin(c, maya);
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
    return orgs;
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
  const pool = createPgPool(connection, { max: 1 });
  let orgs;
  try {
    const c = await pool.connect();
    try {
      orgs = await prepare(c, database, app);
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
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

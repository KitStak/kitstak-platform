/** Configuration transitions on the seeded CI database, before the parallel readers run.
 * Hash every business table, including rows reached via parents rather than org_id.
 * Keep only counts and digests in process. Never emit business data. */
import assert from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import {
  MODULES,
  getEntitlementsFresh,
  moduleAccess,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
  type Module,
  type EntitlementWrite,
} from '@kitstak/entitlements';

const url = new URL(process.env.DATABASE_URL ?? '');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.search, '');
assert.match(url.pathname, /^\/kitstak(?:_history07)?$/);
const client = new pg.Client({ connectionString: url.href });
const db = drizzle(client) as unknown as EntitlementsDb;

async function inventory() {
  const schemas = ['core', 'crm', 'wms', 'pm', 'pulse', 'crew', 'ledger'];
  const { rows } = await client.query<{ schema: string; table_name: string }>(
    `select schemaname as schema, quote_ident(schemaname) || '.' || quote_ident(tablename) as table_name
     from pg_tables where (schemaname = any($1) or schemaname ~ '^wms_[0-9a-f]{32}$')
     and not (schemaname='core' and tablename in ('entitlements','billing_stamps','event_deliveries','event_outbox')) order by 1,2`,
    [schemas],
  );
  for (const schema of schemas)
    assert(
      rows.some((r) => r.schema === schema),
      schema + ' missing',
    );
  // Identifiers are quoted by PostgreSQL. Sort row digests so table order has no effect.
  const query =
    rows
      .map(
        ({ table_name }, index) =>
          `select ${index} as ordinal,count(*)::int as n, md5(string_agg(digest, '' order by digest)) as hash
     from (select md5(to_jsonb(t)::text) as digest from ${table_name} t) as entries`,
      )
      .join(' union all ') + ' order by ordinal';
  async function snapshot() {
    const result = await client.query<{ n: number; hash: string | null }>({ name: 'history', text: query });
    assert.equal(result.rows.length, rows.length);
    return result.rows;
  }
  const baseline = await snapshot();
  for (const schema of schemas)
    assert(
      rows.some((r, i) => r.schema === schema && baseline[i]!.n > 0),
      schema + ' is empty',
    );
  console.log('History baseline:', rows.length, 'tables in seven schemas and tenant warehouses');
  return async (step: string) => {
    const after = await snapshot();
    baseline.forEach((value, i) =>
      assert.deepEqual(after[i], value, step + ' changed ' + rows[i]!.table_name),
    );
  };
}

async function run() {
  const { rows } = await client.query<{ id: string }>(
    "select id from core.organization where slug='kitstak'",
  );
  assert.equal(rows.length, 1);
  const orgId = rows[0]!.id;
  // CRM seeds Northwind. Add a workspace to the organization with seeded Ledger invoices.
  await client.query("insert into crm.workspaces(org_id,name,position) values ($1,'History fixture',1)", [
    orgId,
  ]);
  const records = await client.query(
    `select exists(select 1 from core.customers where org_id=$1) as customers,
      exists(select 1 from crm.workspaces where org_id=$1) as crm,
      exists(select 1 from pm.projects where org_id=$1) as projects,
      exists(select 1 from pulse.jobs where org_id=$1) as pulse,
      exists(select 1 from crew.people where org_id=$1) as crew,
      exists(select 1 from ledger.invoices where org_id=$1) as ledger,
      exists(select 1 from core.wms_tenants where org_id=$1 and schema_name='wms' and status='active')
        and exists(select 1 from wms.warehouses) as wms`,
    [orgId],
  );
  for (const [app, present] of Object.entries(records.rows[0]))
    assert.equal(present, true, app + ' seed is missing');
  const unchanged = await inventory();
  const now = new Date();
  const write = (module: Module, status: EntitlementWrite['status']) =>
    setEntitlement(db, {
      orgId,
      module,
      status,
      source: 'stripe',
      periodEnd: now,
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
  const clear = () => client.query('delete from core.entitlements where org_id=$1', [orgId]);
  let checks = 0;
  for (const mode of ['solo', 'together']) {
    for (const app of MODULES) {
      await clear();
      if (mode === 'together')
        for (const sibling of MODULES) if (sibling !== app) assert(await write(sibling, 'active'));
      const check = async (step: string, expected: string) => {
        const snapshot = await getEntitlementsFresh(db, orgId);
        for (const mod of MODULES)
          assert.equal(
            moduleAccess(snapshot[mod], now),
            mod === app ? expected : mode === 'solo' ? 'locked' : 'full',
            step + ' ' + mod,
          );
        await unchanged(step + ' ' + app);
        checks++;
      };
      assert.equal((await getEntitlementsFresh(db, orgId))[app], null);
      assert(await write(app, 'active'));
      assert(await write(app, 'active'));
      await check('TC-1 add', 'full');
      assert(await write(app, 'canceled'));
      await check('TC-2 remove', 'read_only');
      assert(await write(app, 'active'));
      await check('TC-6 restore', 'full');
      await revokeModule(db, orgId, app);
      assert.equal(await write(app, 'active'), false);
      await check('TC-5 staff revoke survives billing write', 'locked');
    }
  }
  await clear();
  for (const status of ['past_due', 'canceled'] as const) {
    for (const app of MODULES) assert(await write(app, 'active'));
    const active = await getEntitlementsFresh(db, orgId);
    for (const app of MODULES) assert.equal(moduleAccess(active[app], now), 'full');
    for (const app of MODULES) assert(await write(app, status));
    const snapshot = await getEntitlementsFresh(db, orgId);
    for (const app of MODULES) {
      assert.equal(moduleAccess(snapshot[app], now), status === 'past_due' ? 'full' : 'read_only');
      assert.equal(moduleAccess(snapshot[app], new Date(now.getTime() + 8 * 86400000)), 'read_only');
    }
    await unchanged(status);
    checks++;
  }
  console.log('Verified', checks, 'subscription transitions with unchanged business history.');
}

async function main() {
  await client.connect();
  try {
    await client.query('begin isolation level repeatable read');
    await client.query('set local jit = off');
    await run();
  } finally {
    try {
      await client.query('rollback');
    } finally {
      await client.end();
    }
  }
}
void main();

// CM-4 HTTP checks: advance one paid product on one prepared, disposable CI clone.
// Portal is included in Core and never takes a plan transition.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import {
  MODULES,
  isModule,
  isDevAllowAll,
  moduleAccess,
  readBillingStamp,
  releaseModule,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
  type Module,
} from '@kitstak/entitlements';
import { createPgPool } from '@kitstak/db/client-pg';
import { entitlements } from '@kitstak/db/schema';

type State = 'F' | 'V' | 'L';
const access = { F: 'full', V: 'read_only', L: 'locked' } as const;
let phase = 'checking CI configuration';

async function preparedOrgs(c: PoolClient, database: string, app: Module) {
  const clone = await c.query(
    `select 1 where current_database()=$1
    and not exists (select from core.capability_settings where not enabled)
    and exists (
      select from core.organization o join core.member m on m.organization_id=o.id
      join core."user" u on u.id=m.user_id
      where o.id='0c4a7d2e-5b1f-4e8a-9d3c-6f2b8a1e4c70' and o.slug='northwind-robotics'
        and o.metadata::jsonb->>'demo'='true'
        and ((u.email='maya@northwind-robotics.example' and u.name='Maya Chen' and m.role='owner')
          or (u.email='lucas@northwind-robotics.example' and u.name='Lucas Silva' and m.role='guest'))
      having count(distinct u.email)=2)`,
    [database],
  );
  ok(clone.rowCount === 1);
  const { rows } = await c.query<{ id: string; slug: string; apps: string[] }>(`select o.id,o.slug,
    array(select app from core.role_cutover where org_id=o.id order by app) apps
    from core.organization o order by o.slug`);
  deepStrictEqual(
    rows.map((o) => o.slug).filter((s) => s !== 'ledger-only'),
    ['crew-only', 'kitstak', 'northwind-robotics'],
  );
  const expected = database === 'kitstak_http_next' ? ['core', app] : [];
  const bootstrap = await c.query('select app from core.role_bootstrap order by app');
  deepStrictEqual(
    bootstrap.rows.map((r) => r.app),
    expected,
  );
  for (const org of rows) deepStrictEqual(org.apps, expected);
  return rows.map((o) => o.id);
}

// Check both the billing row shape and the access decision used by app readers.
async function verify(db: EntitlementsDb, orgs: string[], app: Module, state: State) {
  const rows = await db.select().from(entitlements);
  ok(rows.length === orgs.length * MODULES.length);
  for (const orgId of orgs)
    for (const product of MODULES) {
      const row = rows.find((r) => r.orgId === orgId && r.module === product);
      const expected = product === app ? state : 'F';
      ok(row && row.stripePriceId === null && row.stripeSubscriptionId === null);
      ok(row.status === (expected === 'F' ? 'active' : 'canceled'));
      ok(row.source === (expected === 'V' ? 'stripe' : 'manual'));
      ok(row.seats === (expected === 'F' ? 1000 : null));
      ok((row.revokedAt !== null) === (expected === 'L'));
      // revokeModule preserves the previous period end.
      ok(
        expected === 'F'
          ? row.currentPeriodEnd === null
          : row.currentPeriodEnd && row.currentPeriodEnd.getTime() < Date.now(),
      );
      ok(moduleAccess({ ...row, periodEnd: row.currentPeriodEnd }) === access[expected]);
    }
}

async function advance(c: PoolClient, database: string, app: Module, state: 'V' | 'L') {
  const db = drizzle(c) as unknown as EntitlementsDb;
  await c.query('begin');
  try {
    await c.query("set local lock_timeout='5s'");
    await c.query('lock table core.entitlements in share row exclusive mode');
    await c.query(
      'lock table core.organization,core.role_bootstrap,core.role_cutover,core.capability_settings in share mode',
    );
    const orgs = await preparedOrgs(c, database, app);
    phase = 'checking the previous plan';
    await verify(db, orgs, app, state === 'V' ? 'F' : 'V');
    phase = 'writing the next plan';
    const periodEnd = new Date(Date.now() - 60_000);
    for (const orgId of orgs) {
      const before = await readBillingStamp(db, orgId);
      ok(before && before !== '0');
      if (state === 'V') {
        // Billing cannot overwrite an active manual grant. Release just this
        // fixture grant in the same transaction before simulating expiry.
        ok(await releaseModule(db, orgId, app));
        ok(
          await setEntitlement(db, {
            orgId,
            module: app,
            status: 'canceled',
            source: 'stripe',
            periodEnd,
            seats: null,
            stripeSubscriptionId: null,
            stripePriceId: null,
          }),
        );
      } else await revokeModule(db, orgId, app);
      const after = await readBillingStamp(db, orgId);
      ok(after && BigInt(after) > BigInt(before));
    }
    phase = 'verifying all six modules';
    await verify(db, orgs, app, state);
    await c.query('commit');
    return orgs.length;
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}

async function main() {
  const [app, state] = process.argv.slice(2);
  ok(process.argv.length === 4 && app && isModule(app) && (state === 'V' || state === 'L'));
  ok(process.env.CI === 'true' && process.env.NODE_ENV !== 'production' && !isDevAllowAll());
  const connection = process.env.DATABASE_URL;
  ok(connection && connection === process.env.DIRECT_URL && URL.canParse(connection));
  const url = new URL(connection);
  ok(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      ['5432', '5544'].includes(url.port) &&
      !url.search &&
      !url.hash &&
      ['/kitstak_http_base', '/kitstak_http_next'].includes(url.pathname),
  );
  const database = url.pathname.slice(1);
  phase = 'checking the prepared clone';
  const pool = createPgPool(connection, {
    max: 1,
    onIdleClientError: () => {
      process.exitCode = 1;
    },
  });
  try {
    const c = await pool.connect();
    try {
      const organizations = await advance(c, database, app, state);
      console.log(JSON.stringify({ app, database, state, organizations, access: access[state] }));
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}

// Do not expose database URLs, queries, fixture identities or assertion details.
void main().catch(() => {
  console.error('HTTP plan failed while ' + phase);
  process.exitCode = 1;
});

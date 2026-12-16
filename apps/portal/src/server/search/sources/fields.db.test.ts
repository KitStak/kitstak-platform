import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import type { SearchContext } from '../context';
import { searchCrew } from './crew';
import { searchLedger } from './ledger';
import { searchProjects } from './projects';
import { searchPulse } from './pulse';

vi.mock('server-only', () => ({}));
const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw Error('Search field checks require PostgreSQL');

test.skipIf(!connectionString)(
  'Portal results, links and hidden keywords follow live field restrictions and revocation',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    const orgId = randomUUID(),
      userId = randomUUID(),
      site = randomUUID(),
      person = randomUUID(),
      client = randomUUID(),
      customer = randomUUID(),
      program = randomUUID(),
      invoice = randomUUID();
    const ctx = {
      db: createPgDb(pool),
      orgId,
      userId,
      orgRoleRaw: 'owner',
      orgSlug: 'demo',
      query: 'Zephyr',
      appUrl: {
        projects: 'https://projects.test',
        pulse: 'https://pulse.test',
        crew: 'https://crew.test',
        ledger: 'https://ledger.test',
      },
    } as SearchContext;
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew,ledger,pulse,projects');
    try {
      await pool.query('begin');
      await pool.query("insert into core.organization(id,name,slug,created_at) values ($1,'Test',$2,now())", [
        orgId,
        orgId,
      ]);
      await pool.query(
        `insert into core."user"(id,name,email,email_verified,created_at,updated_at) values($1,'Reader',$2,true,now(),now())`,
        [userId, userId + '@example.test'],
      );
      await pool.query(
        "insert into core.member(id,organization_id,user_id,role,created_at) values($1,$2,$3,'owner',now())",
        [randomUUID(), orgId, userId],
      );
      await pool.query(
        "insert into crew.sites(id,org_id,code,name,week_start,timezone) values ($1,$2,'A','Site A',0,'UTC')",
        [site, orgId],
      );
      await pool.query(
        "insert into crew.people(id,org_id,number,first_name,last_name,home_site_id,email,phone) values($1,$2,'123','Zephyr','Person',$3,'confidential@example.test','5555550123')",
        [person, orgId, site],
      );
      await pool.query(
        "insert into pulse.clients(id,org_id,name,code,contact_email) values($1,$2,'Zephyr Pulse','ZP','confidential@example.test')",
        [client, orgId],
      );
      await pool.query("insert into core.customers(id,org_id,code,name) values($1,$2,'ZL','Zephyr Ledger')", [
        customer,
        orgId,
      ]);
      await pool.query(
        "insert into ledger.invoices(id,org_id,customer_id,kind,number,status,issue_date,bill_to_code,bill_to_name,bill_to_emails,total_cents,subtotal_cents,balance_cents) values($1,$2,$3,'invoice','INV-ZL','sent',current_date,'ZL','Zephyr Ledger','{}',873177,873177,873177)",
        [invoice, orgId, customer],
      );
      await pool.query(
        "insert into pm.projects(id,org_id,key,name,position,visibility,kind) values ($1,$2,'ZPH','Zephyr program','1','org','program')",
        [program, orgId],
      );
      await pool.query(
        "insert into pm.program_settings(program_id,org_id,timezone,monthly_target_cents) values($1,$2,'UTC',754381)",
        [program, orgId],
      );
      const scopes = (app: string) =>
        app === 'crew' ? { site: 'all' } : app === 'projects' ? { project: [program] } : {};
      for (const app of ['crew', 'pulse', 'ledger', 'projects']) {
        await pool.query(
          'insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,$3,$4,$5)',
          [orgId, userId, app, app + '.owner', scopes(app)],
        );
      }
      const read = async (query = ctx.query) => [
        ...(await searchProjects({ ...ctx, query })),
        ...(await searchCrew({ ...ctx, query })),
        ...(await searchPulse({ ...ctx, query })),
        ...(await searchLedger({ ...ctx, query })),
      ];
      const recall = async () =>
        (
          await searchLedger({
            ...ctx,
            query: 'Invoice INV-ZL',
            remembered: { key: 'INV-ZL', parent: 'invoices' },
          })
        ).filter((item) => item.id === invoice);
      expect(await recall()).toHaveLength(1);
      const initial = await read();
      expect(initial.map((r) => r.id)).toEqual(
        expect.arrayContaining([client, person, invoice, customer, program]),
      );
      expect(initial.some((r) => r.title === 'Profit')).toBe(true);
      expect(JSON.stringify(initial)).not.toMatch(/754381|873177|confidential|5555550123/);
      // A balance denial alone must not remove permitted invoice links.
      const noBalances = randomUUID();
      await pool.query("insert into core.roles(id,org_id,app,label) values($1,$2,'ledger','No balances')", [
        noBalances,
        orgId,
      ]);
      await pool.query(
        "insert into core.role_permissions(role_id,permission,effect) values($1,'ledger.balances','deny')",
        [noBalances],
      );
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'ledger',$3)",
        [orgId, userId, noBalances],
      );
      const links = await recall();
      expect(links).toHaveLength(1);
      expect(JSON.stringify(links)).not.toMatch(/873177|8,731/);
      expect((await read('873177')).some((r) => r.id === invoice)).toBe(false);
      for (const [app, fields] of Object.entries({
        projects: ['projects.money'],
        crew: ['crew.private', 'crew.pay'],
        pulse: ['pulse.money', 'pulse.wages'],
        ledger: ['ledger.money'],
      })) {
        const id = randomUUID();
        await pool.query("insert into core.roles(id,org_id,app,label) values($1,$2,$3,'Restricted')", [
          id,
          orgId,
          app,
        ]);
        for (const field of fields)
          await pool.query(
            "insert into core.role_permissions(role_id,permission,effect) values($1,$2,'deny')",
            [id, field],
          );
        await pool.query(
          'insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,$3,$4,$5)',
          [orgId, userId, app, id, scopes(app)],
        );
      }
      const restricted = await read();
      expect(await recall()).toEqual([]);
      expect(restricted.find((r) => r.id === program)).toMatchObject({
        title: 'Zephyr program',
        href: 'https://projects.test/programs/ZPH',
      });
      expect((await read('754381')).some((r) => r.id === program)).toBe(false);
      expect(restricted.some((r) => r.id === person)).toBe(true);
      expect(restricted.find((r) => r.id === client)?.href).toContain('/jobs?');
      expect(restricted.some((r) => r.id === invoice || r.id === customer || r.title === 'Profit')).toBe(
        false,
      );
      expect(JSON.stringify(restricted)).not.toMatch(/754381|873177|confidential|5555550123/);
      expect((await read('confidential')).some((r) => r.id === person || r.id === client)).toBe(false);
      await pool.query('delete from core.member_roles where org_id=$1', [orgId]);
      expect(await read()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await pool.query('rollback');
      await pool.end();
    }
  },
  120000,
);

test.skipIf(!connectionString)(
  'WMS search follows Core customer renames and rejects incomplete or revoked scopes',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    try {
      await pool.query('begin');
      const { searchWms } = await import('./wms');
      const { rows } = await pool.query(`
      select c.id, c.org_id as "orgId", m.user_id as "userId"
      from core.wms_tenants t join core.customers c on c.org_id=t.org_id
      join wms.clients w on c.id::text=w.id
      join core.member m on m.organization_id=c.org_id
      join wms.user_profiles p on p.user_id=m.user_id
      where t.schema_name='wms' and t.status='active' and p.legacy_role='admin'
        and not p.is_api_user and p.all_clients and c.deleted_at is null
        and not exists(select from core.member_roles r where r.org_id=c.org_id and r.user_id=m.user_id and r.app='wms')
      order by c.id limit 1`);
      expect(rows, 'Run the CRM and WMS demo seeds').toHaveLength(1);
      const { id, orgId, userId } = rows[0];
      const local = 'Stale' + randomUUID().slice(0, 8),
        shared = 'Current' + randomUUID().slice(0, 8);
      await pool.query('update wms.clients set name=$1 where id=$2', [local, id]);
      await pool.query('update core.customers set name=$1 where id=$2 and org_id=$3', [shared, id, orgId]);
      const db = createPgDb(pool);
      const search = async (query: string) =>
        await searchWms({
          db,
          orgId,
          userId,
          orgRoleRaw: 'owner',
          orgSlug: 'demo',
          query,
          appUrl: { wms: 'https://wms.test' },
        } as SearchContext);
      const hits = async (query: string) =>
        (await search(query)).filter((row) => row.kind === 'customer' && row.id === id);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
      expect(await hits(shared)).toEqual([]);
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'wms','wms.admin',$3)",
        [orgId, userId, { client: [id], warehouse: 'all' }],
      );
      expect(await hits(shared)).toMatchObject([{ title: shared }]);
      expect(await hits(local)).toEqual([]);
      // Keep the order searchable with all three carrier fields denied. Neither
      // results nor keyword matches may include the underlying field values.
      const {
        rows: [order],
      } = await pool.query(
        'select id from wms.shipment_orders where deleted_at is null and warehouse_id is not null order by id limit 1',
      );
      expect(
        order,
        'Run the WMS demo seed with at least one non-deleted order assigned to a warehouse',
      ).toBeDefined();
      const code = 'Order' + randomUUID().slice(0, 8);
      await pool.query(
        "update wms.shipment_orders set code=$1,client_id=$2,total_shipping_cost=873177,shipping_account_number='Account883220',rate=754381 where id=$3",
        [code, id, order.id],
      );
      const mask = randomUUID();
      await pool.query(
        "insert into core.roles(id,org_id,app,label) values($1,$2,'wms','Restricted carrier')",
        [mask, orgId],
      );
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,'wms',$3,$4)",
        [orgId, userId, mask, { client: [id], warehouse: 'all' }],
      );
      const orders = async (query: string) => (await search(query)).filter((r) => r.id === order.id);
      for (const field of ['carrier_cost', 'carrier_account_data', 'rate_shopping_data']) {
        await pool.query(
          "insert into core.role_permissions(role_id,permission,effect) values($1,$2,'deny')",
          [mask, 'wms.' + field],
        );
        const visible = await orders(code);
        expect(visible).toHaveLength(1);
        expect(JSON.stringify(visible)).not.toMatch(/873177|Account883220|754381/);
      }
      for (const term of ['873177', 'Account883220', '754381']) expect(await orders(term)).toEqual([]);
      await pool.query('delete from core.member_roles where role_id=$1', [mask]);
      for (const scope of [{ warehouse: 'all' }, { warehouse: 'all', client: [randomUUID()] }]) {
        await pool.query(
          "update core.member_roles set scopes=$3 where org_id=$1 and user_id=$2 and app='wms'",
          [orgId, userId, scope],
        );
        expect(await orders(code)).toEqual([]);
      }
      // Restrict the live profile to one warehouse. A disjoint catalog grant
      // must not reveal this customer, even though the client itself matches.
      const {
        rows: [warehouse],
      } = await pool.query('select id from wms.warehouses order by id limit 1');
      await pool.query("update wms.user_profiles set legacy_role='operator' where user_id=$1", [userId]);
      await pool.query('delete from wms.user_warehouses where user_id=$1', [userId]);
      await pool.query('insert into wms.user_warehouses(user_id,warehouse_id) values ($1,$2)', [
        userId,
        warehouse.id,
      ]);
      for (const allowed of [false, true]) {
        await pool.query(
          "update core.member_roles set scopes=$3 where org_id=$1 and user_id=$2 and app='wms'",
          [orgId, userId, { client: [id], warehouse: [allowed ? warehouse.id : randomUUID()] }],
        );
        expect(await hits(shared)).toHaveLength(allowed ? 1 : 0);
      }
      await pool.query(
        "update core.member_roles set scopes=$3 where org_id=$1 and user_id=$2 and app='wms'",
        [orgId, userId, { client: [id] }],
      );
      expect(await hits(shared)).toEqual([]);
      await pool.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='wms'", [
        orgId,
        userId,
      ]);
      expect(await hits(shared)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await pool.query('rollback');
      await pool.end();
    }
  },
  120000,
);

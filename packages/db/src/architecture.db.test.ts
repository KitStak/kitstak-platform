/**
 * The shape of the one platform database, read from a migrated database
 * (docs/architecture/TARGET.md): DB-11, one Postgres with a schema per domain, and ME-01, the
 * organization and its membership live in core and every app points at them.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseReady, TEST_DATABASE_URL } from './programs/test-support';

/** One table from each migration stream. All of them must answer on the same connection. */
const STREAM_TABLES = [
  'core.organization',
  'crm.items',
  'wms.work_orders',
  'pm.projects',
  'pulse.jobs',
  'crew.people',
  'ledger.invoices',
] as const;
const DOMAIN_SCHEMAS = ['core', 'crew', 'crm', 'ledger', 'pm', 'pulse', 'wms'];

/**
 * Organization columns without a foreign key to core.organization. Each is an audit, history or
 * billing record that must outlive the organization, or a row whose parent carries the key.
 * A new table is not added here: it gets the foreign key.
 */
const ORG_COLUMNS_WITHOUT_KEY = [
  'core.audit_events.org_id',
  'core.billing_stamps.org_id',
  'core.billing_trial_uses.org_id',
  'core.catalog_bindings.org_id',
  'core.catalog_history.org_id',
  'core.contact_channels.org_id',
  'core.event_deliveries.org_id',
  'core.link_owners.org_id',
  'core.role_change_log.org_id',
  'crm.core_item_links.org_id',
  'crm.customer_links.org_id',
];

const ready = await databaseReady(STREAM_TABLES);

describe.skipIf(!ready)('platform database shape', () => {
  let client: pg.Client;
  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
  });

  it('DB-11: every domain is a schema of the one database', async () => {
    const database = await client.query<{ name: string }>('select current_database() as name');
    expect(database.rows).toHaveLength(1);
    const schemas = await client.query<{ name: string }>(
      `select nspname as name from pg_namespace
        where nspname !~ '^pg_' and nspname not in ('information_schema', 'public', 'drizzle')
          and nspname !~ '^wms_'
        order by 1`,
    );
    // Extra warehouses get their own wms_ schema in this same database, never another database.
    expect(schemas.rows.map((row) => row.name)).toEqual(DOMAIN_SCHEMAS);
    // No domain reaches another server: no foreign tables, no foreign servers.
    const foreign = await client.query(
      `select (select count(*)::int from pg_foreign_server) as servers,
              (select count(*)::int from pg_foreign_table) as tables`,
    );
    expect(foreign.rows[0]).toEqual({ servers: 0, tables: 0 });
    // One statement counts the rows of a table from every stream. Postgres cannot reference
    // another database in a statement, so this only runs when all seven live in this one.
    const counted = await client.query<{ name: string; rows: string }>(
      STREAM_TABLES.map((table) => `select '${table}' as name, (select count(*) from ${table}) as rows`).join(
        ' union all ',
      ),
    );
    expect(counted.rows.map((row) => row.name)).toEqual([...STREAM_TABLES]);
    for (const row of counted.rows) expect(Number(row.rows), row.name).toBeGreaterThanOrEqual(0);
  });

  it('ME-01: the organization and its membership exist once, in core', async () => {
    const tables = await client.query<{ name: string }>(
      `select table_schema || '.' || table_name as name from information_schema.tables
        where table_type = 'BASE TABLE' and table_name in ('organization', 'organizations', 'org', 'orgs', 'member', 'members', 'membership', 'memberships', 'invitation', 'invitations')
          and table_schema not in ('pg_catalog', 'information_schema')
        order by 1`,
    );
    expect(tables.rows.map((row) => row.name)).toEqual([
      'core.invitation',
      'core.member',
      'core.organization',
    ]);
    // Membership ties a core user to a core organization.
    const membership = await client.query<{ target: string }>(
      `select confrelid::regclass::text as target from pg_constraint
        where contype = 'f' and conrelid = 'core.member'::regclass order by 1`,
    );
    expect(membership.rows.map((row) => row.target)).toEqual(
      expect.arrayContaining(['core.organization', 'core."user"']),
    );
  });

  it('ME-01: every app table that names an organization points at core.organization', async () => {
    const columns = await client.query<{ name: string; keyed: boolean }>(
      `select c.table_schema || '.' || c.table_name || '.' || c.column_name as name,
              exists (
                select 1 from pg_constraint k
                  join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                 where k.contype = 'f'
                   and k.conrelid = (quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass
                   and k.confrelid = 'core.organization'::regclass
                   and a.attname = c.column_name
              ) as keyed
         from information_schema.columns c
         join information_schema.tables t using (table_schema, table_name)
        where t.table_type = 'BASE TABLE'
          and c.column_name in ('org_id', 'organization_id')
          and c.table_schema = any ($1)
        order by 1`,
      [DOMAIN_SCHEMAS],
    );
    expect(columns.rows.length).toBeGreaterThan(250);
    // The WMS keeps a schema per organization and no organization column: core.wms_tenants ties
    // each warehouse schema to its organization.
    for (const schema of DOMAIN_SCHEMAS.filter((name) => name !== 'wms')) {
      expect(
        columns.rows.some((row) => row.name.startsWith(`${schema}.`) && row.keyed),
        `${schema} points at core.organization`,
      ).toBe(true);
    }
    expect(columns.rows.filter((row) => !row.keyed).map((row) => row.name)).toEqual(ORG_COLUMNS_WITHOUT_KEY);
    const tenants = await client.query<{ target: string }>(
      `select confrelid::regclass::text as target from pg_constraint
        where contype = 'f' and conrelid = 'core.wms_tenants'::regclass`,
    );
    expect(tenants.rows.map((row) => row.target)).toContain('core.organization');
  });
});

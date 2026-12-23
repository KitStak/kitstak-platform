/**
 * Tenant migration stream: schema changes applied to EVERY org's WMS schema.
 *
 * The legacy `drizzle/` stream (0000-0012) only ever targets the platform `wms` schema — it
 * builds tables in `public` and moves them, and mixes in `core` DDL — so it is FROZEN for WMS
 * table changes. Any change to WMS tables from now on is an entry in `TENANT_MIGRATIONS`
 * below, written against the placeholder schema `__TENANT__`:
 *
 *     { name: '0001_orders_add_priority',
 *       sql: 'ALTER TABLE __TENANT__.shipment_orders ADD COLUMN priority integer' }
 *
 * `applyTenantMigrations` runs pending entries, in order, against `wms` first and then each
 * registered tenant schema, each entry in its own transaction, recording it in that schema's
 * `__tenant_migrations` ledger. New tenants are cloned from `wms` (already at head) and copy
 * its ledger, so they never replay history. Kept as code (not .sql files) so the serverless
 * bundle always carries it. Entries are append-only: never edit or reorder an applied one.
 *
 * Remember the Drizzle table definitions in `src/server/db/schema/*` too.
 *
 * Relative imports only (run from the tsx migration script).
 */
import { ORDER_CENTS } from './order-cents';
import { sql } from 'drizzle-orm';
import { assertWmsSchemaName, WMS_PLATFORM_SCHEMA } from '@kitstak/db/wms-tenants';
import type { AppDb } from '../api/db';
import { dbAll, dbRun } from '../db/sql';

export const TENANT_MIGRATIONS_TABLE = '__tenant_migrations';
export const TENANT_PLACEHOLDER = '__TENANT__';

export interface TenantMigration {
  /** `NNNN_description`, unique and sortable. */
  readonly name: string;
  /** Statements separated by `--> statement-breakpoint`; `__TENANT__` = the target schema. */
  readonly sql: string;
}

/**
 * Trigram indexes for the Portal home page search (apps/portal/src/server/search/sources/wms.ts),
 * which looks for typed text anywhere inside these columns (`ILIKE '%text%'`). Without them every
 * search reads every order and product of the warehouse.
 *
 * `pg_trgm` may live in any schema (Supabase keeps extensions in `extensions`), so the operator
 * class is looked up, not assumed. Where the extension cannot be installed (PGlite in tests, a
 * role without the right) the indexes are skipped with a warning: the search still works, slower.
 * Not mirrored in the Drizzle table definitions: nothing in the WMS reads these indexes by name.
 */
const SEARCH_TRGM_INDEXES = `
DO $$
DECLARE
  ops text;
  target record;
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pg_trgm is not available (%), search indexes skipped', SQLERRM;
    RETURN;
  END;
  SELECT quote_ident(n.nspname) || '.gin_trgm_ops' INTO ops
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pg_trgm';
  FOR target IN
    SELECT * FROM (VALUES
      ('shipment_orders', 'shipment_orders_code_trgm_idx', 'code'),
      ('shipment_orders', 'shipment_orders_store_number_trgm_idx', 'store_order_number'),
      ('shipment_orders', 'shipment_orders_tracking_trgm_idx', 'tracking_number'),
      ('shipment_orders', 'shipment_orders_customer_trgm_idx', 'customer_name'),
      ('products', 'products_sku_trgm_idx', 'sku'),
      ('products', 'products_name_trgm_idx', 'name'),
      ('products', 'products_barcode_trgm_idx', 'barcode'),
      ('work_orders', 'work_orders_code_trgm_idx', 'code')
    ) AS t(tbl, idx, col)
  LOOP
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON __TENANT__.%I USING gin (%I %s)', target.idx, target.tbl, target.col, ops);
  END LOOP;
END $$`;

/**
 * The global damage reason "Quarantined" (return station Quarantine receives carry it, so the
 * units are held until the reason is cleared). Data, not DDL: added once to every warehouse that
 * already has lookup values, unless a global "Quarantined" damage reason exists (an admin's own,
 * active or not, is kept as is). An empty schema (a fresh database before its seed, the test
 * template) gets nothing here: the seed and the starter seed add it from GLOBAL_LOOKUPS.
 */
const QUARANTINED_DAMAGE_REASON = `
INSERT INTO __TENANT__.lookup_values (id, type, name, sort_order, is_active, created_at, updated_at)
SELECT gen_random_uuid()::text, 'damage_reason', 'Quarantined',
  (SELECT coalesce(max(sort_order), -1) + 1 FROM __TENANT__.lookup_values WHERE type = 'damage_reason'),
  true, stamp.at, stamp.at
FROM (SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) stamp
WHERE EXISTS (SELECT 1 FROM __TENANT__.lookup_values)
  AND NOT EXISTS (
    SELECT 1 FROM __TENANT__.lookup_values
    WHERE type = 'damage_reason' AND name = 'Quarantined' AND client_id IS NULL AND warehouse_id IS NULL
  )
ON CONFLICT DO NOTHING`;

/**
 * F-26: eight more customer return reasons (the starter list had six). Data, not DDL, added like
 * 0003: only to a schema whose global return reasons were seeded (an empty schema gets them from
 * the seed), and a name already there in any letter case is skipped. Admins edit the list in
 * Settings > Data setup > Return process. Kept in step with RETURN_REASONS_ADDED in the seed.
 */
const MORE_RETURN_REASONS = `
INSERT INTO __TENANT__.lookup_values (id, type, name, sort_order, is_active, created_at, updated_at)
SELECT gen_random_uuid()::text, 'return_reason', r.name,
  (SELECT coalesce(max(sort_order), -1) FROM __TENANT__.lookup_values WHERE type = 'return_reason') + r.ord,
  true, stamp.at, stamp.at
FROM (VALUES
  ('Wrong item sent', 1), ('Missing parts or accessories', 2), ('Arrived too late', 3),
  ('No longer needed', 4), ('Quality not as expected', 5), ('Better price elsewhere', 6),
  ('Duplicate order', 7), ('Refused or undeliverable', 8)
) AS r(name, ord)
CROSS JOIN (SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) stamp
WHERE EXISTS (
    SELECT 1 FROM __TENANT__.lookup_values
    WHERE type = 'return_reason' AND client_id IS NULL AND warehouse_id IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM __TENANT__.lookup_values x
    WHERE x.type = 'return_reason' AND lower(x.name) = lower(r.name)
  )
ON CONFLICT DO NOTHING`;

/**
 * F-110: the Warehouse Clerk permissions the built-in Supervisor role lacked, so a Supervisor can
 * still assign Warehouse Clerk now that a role can only be given by someone holding all of it.
 * Only the built-in role (key `manager`, `is_system`) changes; custom roles keep what they have.
 * A second run adds nothing (primary key on role and permission). Frozen copy of
 * `SUPERVISOR_CLERK_PERMISSIONS` in `src/server/auth/permission-catalog.ts` (a test keeps them equal).
 */
const SUPERVISOR_CLERK_PERMISSIONS = `
INSERT INTO __TENANT__.role_permissions (role_id, permission)
SELECT r.id, p.permission
FROM __TENANT__.roles r
CROSS JOIN (VALUES
  ('fulfillment.shipment_orders.create_return_label'),
  ('fulfillment.job_management.print_packing_list'),
  ('fulfillment.job_management.print_mobile_cart_layout'),
  ('mobile.picking.alternate_license_plate'),
  ('mobile.picking.inventory_lookup_by_lp_product')
) AS p(permission)
WHERE r.key = 'manager' AND r.is_system = true
ON CONFLICT DO NOTHING`;

/**
 * F-23: settings of the default ecommerce picking job type (every order, batches of up to 50).
 * Frozen copy of `defaultPickingSettings()` in `src/server/domain/default-job-types.ts` (a test
 * keeps them equal).
 */
export const DEFAULT_PICKING_SETTINGS_SQL_JSON =
  '{"template":"Custom","orderScope":"All Orders","picking":{"overrideForLastJob":true,"onlyPick":false,' +
  '"onlyPack":false,"createLoadingTask":false,"disableFullLpPicking":false,"autoCompletePickingTasks":false,' +
  '"createSortingTask":false,"oneByOneSorting":false,"disableToteScanning":false,"enablePickerSelfAssign":false},' +
  '"batch":{"method":"Nof Order","min":1,"max":50},"mobileScreens":{"pickAndSort":false,"pickToLocation":false},' +
  '"count":{"oneByOneCount":false,"autoUpdateNoDifferenceLines":false,"instantCount":false,' +
  '"lockLocationForInstantCount":false,"autoFillTrackingAttributes":false,"blindCount":false},' +
  '"replenishment":{"algorithmMethod":"FEFO","flow":"Pick & Put","type":"Static","allowExceedTaskQuantity":false,' +
  '"updateTaskQuantityIfLessPicked":false,"pickFullPack":false,"zoneBased":false,' +
  '"allowHigherPackTypeConversion":false,"locationGroupBased":false,"onlyPickFullLp":false,' +
  '"allowScanningAnotherPutLocation":false,"allowSuggestAnother":false,"enableLpSwap":false},' +
  '"workOrder":{"pickingAndKitting":true}}';

/**
 * F-23: the default ecommerce picking job type (ECOM-PICK) for every existing warehouse that has
 * no picking job type yet, so orders can be picked without the job type wizard. Data, not DDL:
 * idempotent (a warehouse with any picking job type, or an ECOM-PICK code, gets nothing). New
 * warehouses get it from `createWarehouse`.
 */
const DEFAULT_PICKING_JOB_TYPE = `
INSERT INTO __TENANT__.job_types
  (id, code, description, warehouse_id, operation_type, template, settings, conditions, is_active, created_at, updated_at)
SELECT gen_random_uuid()::text, 'ECOM-PICK', 'Ecommerce picking (default)', w.id, 'Picking', 'Custom',
  '${DEFAULT_PICKING_SETTINGS_SQL_JSON}'::jsonb, '[]'::jsonb, true, stamp.at, stamp.at
FROM __TENANT__.warehouses w
CROSS JOIN (SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) stamp
WHERE NOT EXISTS (
    SELECT 1 FROM __TENANT__.job_types jt WHERE jt.warehouse_id = w.id AND jt.operation_type = 'Picking'
  )
  AND NOT EXISTS (
    SELECT 1 FROM __TENANT__.job_types jt WHERE jt.warehouse_id = w.id AND lower(jt.code) = 'ecom-pick'
  )
ON CONFLICT DO NOTHING`;

/** Append-only. See the module comment. */
export const TENANT_MIGRATIONS: readonly TenantMigration[] = [
  { name: '0001_search_trgm_indexes', sql: SEARCH_TRGM_INDEXES },
  {
    // Several source rows (lots / bins) per work order component.
    name: '0002_wo_component_sources',
    sql: `ALTER TABLE __TENANT__.work_order_components ADD COLUMN IF NOT EXISTS sources jsonb NOT NULL DEFAULT '[]'::jsonb`,
  },
  { name: '0003_damage_reason_quarantined', sql: QUARANTINED_DAMAGE_REASON },
  {
    // Kit to Order: component lines exploded from a kit line at allocation (fix list F-01).
    name: '0004_order_lines_kit_parent',
    sql: [
      'ALTER TABLE __TENANT__.order_lines ADD COLUMN IF NOT EXISTS kit_parent_line_id text',
      'ALTER TABLE __TENANT__.order_lines ADD COLUMN IF NOT EXISTS kit_component_qty integer',
      'CREATE INDEX IF NOT EXISTS order_lines_kit_parent_idx ON __TENANT__.order_lines (kit_parent_line_id)',
    ].join('\n--> statement-breakpoint\n'),
  },
  {
    // F-07: a one-time fee's due day (null = the next bill).
    name: '0008_billing_fee_charge_on',
    sql: `ALTER TABLE __TENANT__.billing_fees ADD COLUMN IF NOT EXISTS charge_on text`,
  },
  {
    // F-07: the day of the month a contract's monthly periods start on (null = the calc start day).
    name: '0009_billing_contract_bill_day',
    sql: `ALTER TABLE __TENANT__.billing_contracts ADD COLUMN IF NOT EXISTS bill_day integer`,
  },
  {
    // F-07: markup percent on a carrier label cost pass-through fee.
    name: '0010_billing_fee_markup_pct',
    sql: `ALTER TABLE __TENANT__.billing_fees ADD COLUMN IF NOT EXISTS markup_pct double precision`,
  },
  {
    // What the customer paid for shipping and tax on a store order (F-50). The order total is
    // item price - discount + shipping paid + tax. Existing orders keep 0, their total is unchanged.
    name: '0011_orders_shipping_paid_tax',
    sql: `ALTER TABLE __TENANT__.shipment_orders ADD COLUMN IF NOT EXISTS shipping_paid double precision NOT NULL DEFAULT 0
--> statement-breakpoint
ALTER TABLE __TENANT__.shipment_orders ADD COLUMN IF NOT EXISTS tax_amount double precision NOT NULL DEFAULT 0`,
  },
  {
    // F-22: why a shipment email was not sent (held while customer email is off, no address, ...).
    name: '0013_shipment_mail_status',
    sql: `ALTER TABLE __TENANT__.shipments ADD COLUMN IF NOT EXISTS shipment_mail_status text
--> statement-breakpoint
ALTER TABLE __TENANT__.shipments ADD COLUMN IF NOT EXISTS shipment_mail_note text`,
  },
  {
    // F-25: weight of one received pack (a case), in pounds, as captured at receive.
    name: '0014_receipt_case_weight',
    sql: `ALTER TABLE __TENANT__.receipts ADD COLUMN IF NOT EXISTS case_weight_lb double precision`,
  },
  // F-23: a default ecommerce picking job type for warehouses that have none.
  { name: '0018_default_picking_job_type', sql: DEFAULT_PICKING_JOB_TYPE },
  {
    // F-26: the restock flag set at Create RMA, and RMA codes unique per client (a client's own
    // codes can be typed). Every existing code is already unique overall, so the new index fits.
    name: '0020_return_orders_restock_client_code',
    sql: [
      'ALTER TABLE __TENANT__.return_orders ADD COLUMN IF NOT EXISTS restock boolean',
      'CREATE UNIQUE INDEX IF NOT EXISTS return_orders_client_rma_code_idx ON __TENANT__.return_orders (client_id, rma_code)',
      'DROP INDEX IF EXISTS __TENANT__.rma_code_idx',
    ].join('\n--> statement-breakpoint\n'),
  },
  { name: '0021_more_return_reasons', sql: MORE_RETURN_REASONS },
  {
    // F-78: when a shipment plan shipped the order on its Manifest/BOL. Null for an order that shipped
    // another way, before the plan did (db:verify shipped_without_label exempts only plan-shipped orders).
    name: '0022_plan_orders_shipped_at',
    sql: 'ALTER TABLE __TENANT__.shipment_plan_orders ADD COLUMN IF NOT EXISTS shipped_at text',
  },
  // F-110: the built-in Supervisor role gets the Warehouse Clerk permissions it lacked.
  { name: '0023_supervisor_clerk_permissions', sql: SUPERVISOR_CLERK_PERMISSIONS },
  {
    name: '0024_export_policy',
    sql: 'ALTER TABLE __TENANT__.background_tasks ADD COLUMN IF NOT EXISTS export_policy text',
  },
  { name: '0025_deal_order_cents', sql: ORDER_CENTS },
  {
    // DB-09: an approved bill keeps the client name it was approved with. A draft has none. Bills
    // already past draft get today's name, which is what they show now. A second run changes nothing.
    name: '0026_bill_client_name',
    sql: [
      'ALTER TABLE __TENANT__.billing_reports ADD COLUMN IF NOT EXISTS client_name text',
      `UPDATE __TENANT__.billing_reports b SET client_name = c.name FROM __TENANT__.clients c
        WHERE c.id = b.client_id AND b.bill_status <> 'Draft' AND b.client_name IS NULL`,
    ].join('\n--> statement-breakpoint\n'),
  },
];

const BREAKPOINT = '--> statement-breakpoint';

export interface TenantMigrationResult {
  readonly schema: string;
  readonly applied: readonly string[];
}

/** Creates the per-schema ledger (idempotent). */
export async function ensureTenantLedger(db: AppDb, schemaName: string): Promise<void> {
  const schema = assertWmsSchemaName(schemaName);
  await dbRun(
    db,
    sql.raw(
      `CREATE TABLE IF NOT EXISTS "${schema}"."${TENANT_MIGRATIONS_TABLE}" (` +
        `"name" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())`,
    ),
  );
  // Like every WMS table: no PostgREST access (RLS on, no policies).
  await dbRun(db, sql.raw(`ALTER TABLE "${schema}"."${TENANT_MIGRATIONS_TABLE}" ENABLE ROW LEVEL SECURITY`));
}

/** Renders one migration's statements for `schemaName`. */
export function renderTenantMigration(migration: TenantMigration, schemaName: string): string[] {
  const schema = `"${assertWmsSchemaName(schemaName)}"`;
  return migration.sql
    .split(BREAKPOINT)
    .map((statement) => statement.trim())
    .filter(Boolean)
    .map((statement) => statement.replaceAll(TENANT_PLACEHOLDER, schema));
}

/** Applies pending tenant migrations to one schema (on the PLATFORM handle). */
export async function migrateTenantSchema(
  db: AppDb,
  schemaName: string,
  migrations: readonly TenantMigration[] = TENANT_MIGRATIONS,
): Promise<TenantMigrationResult> {
  const schema = assertWmsSchemaName(schemaName);
  await ensureTenantLedger(db, schema);
  const done = new Set(
    (
      await dbAll<{ name: string }>(
        db,
        sql.raw(`SELECT "name" FROM "${schema}"."${TENANT_MIGRATIONS_TABLE}"`),
      )
    ).map((r) => r.name),
  );
  const applied: string[] = [];
  for (const migration of migrations) {
    if (done.has(migration.name)) continue;
    await db.transaction(async (tx) => {
      for (const statement of renderTenantMigration(migration, schema)) await dbRun(tx, sql.raw(statement));
      await dbRun(
        tx,
        sql`INSERT INTO ${sql.identifier(schema)}.${sql.identifier(TENANT_MIGRATIONS_TABLE)} ("name") VALUES (${migration.name})`,
      );
    });
    applied.push(migration.name);
  }
  return { schema, applied };
}

/**
 * `wms` first, then every registered tenant schema that exists (migrations: any status, so a
 * half-provisioned schema still stays at head) or only `active` ones (`activeOnly`: scheduler).
 */
export async function listTenantSchemas(
  db: AppDb,
  options: { readonly activeOnly?: boolean } = {},
): Promise<string[]> {
  const exists = await dbAll<{ ok: boolean }>(
    db,
    sql`SELECT to_regclass('core.wms_tenants') IS NOT NULL AS ok`,
  );
  const rows = exists[0]?.ok
    ? await dbAll<{ schema: string }>(
        db,
        sql`SELECT schema_name AS schema FROM core.wms_tenants WHERE schema_name <> ${WMS_PLATFORM_SCHEMA}
            AND to_regnamespace(schema_name) IS NOT NULL
            AND (${options.activeOnly === true} = false OR status = 'active') ORDER BY created_at`,
      )
    : [];
  return [WMS_PLATFORM_SCHEMA, ...rows.map((r) => assertWmsSchemaName(r.schema))];
}

/** Brings `wms` and every tenant schema to the head of the tenant stream. */
export async function applyTenantMigrations(
  db: AppDb,
  migrations: readonly TenantMigration[] = TENANT_MIGRATIONS,
): Promise<TenantMigrationResult[]> {
  const results: TenantMigrationResult[] = [];
  for (const schema of await listTenantSchemas(db))
    results.push(await migrateTenantSchema(db, schema, migrations));
  return results;
}

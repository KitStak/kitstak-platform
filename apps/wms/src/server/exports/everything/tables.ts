/**
 * The fixed list of warehouse tables "Export everything" writes (T-26, LIFE-04), one CSV file each.
 *
 * The list is code, never a request or database value: a table that is not named here is not
 * exported, and a new table stays out until someone adds it on purpose. Small reference data
 * comes first and the long histories last, so a download that runs out of time (see the caps in
 * `export-everything.ts`) is short on history, not on the records needed to read it.
 *
 * Left out on purpose (`EXCLUDED_TABLES` names each with the reason): sign-in data, integration
 * and carrier credentials, printer tokens, logs, run history, internal job tables and personal
 * screen preferences. `everything-tables.test.ts` fails when a table of the schema file is in neither
 * list, and `tests/unit/export-everything/export-everything.test.ts` when a table of the migrated
 * database is.
 */
import { getTableConfig, integer, text, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import * as s from '@/server/db/schema';

/**
 * Two tables that a migration makes with plain SQL (`drizzle/0004_runtime_tables_rls.sql`) and the
 * app reads with plain SQL, so the schema file does not define them. Described here for the export
 * only. The export test compares the columns with the database.
 */
const eodAutoCloseRules = s.wmsSchema.table('eod_auto_close_rules', {
  id: text('id').primaryKey(),
  warehouseId: text('warehouse_id').notNull(),
  carrierConnectionId: text('carrier_connection_id').notNull(),
  cutoffTime: text('cutoff_time').notNull(),
  isActive: integer('is_active').notNull(),
  lastRunDate: text('last_run_date'),
  lastRunAt: text('last_run_at'),
  lastResult: text('last_result'),
  updatedAt: text('updated_at').notNull(),
  updatedBy: text('updated_by'),
});
const packDrafts = s.wmsSchema.table('pack_drafts', {
  orderId: text('order_id').primaryKey(),
  stationId: text('station_id'),
  state: text('state').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: text('updated_at').notNull(),
});

export interface ExportTable {
  /** The file in the ZIP. */
  readonly file: string;
  /** One line for README.txt. */
  readonly about: string;
  readonly table: PgTable;
  /** Columns that never leave the database (secrets, storage paths). */
  readonly omit?: readonly string[];
}

export const EXPORT_TABLES: readonly ExportTable[] = [
  // Company and reference data
  {
    file: 'company_settings.csv',
    about: 'Company name and account defaults',
    table: s.companySettings,
    omit: ['password_policy'],
  },
  { file: 'warehouses.csv', about: 'Warehouses', table: s.warehouses },
  { file: 'clients.csv', about: 'Clients', table: s.clients },
  { file: 'customers.csv', about: 'Customers', table: s.customers },
  { file: 'vendors.csv', about: 'Vendors', table: s.vendors },
  { file: 'retailers.csv', about: 'Retailers', table: s.retailers },
  {
    file: 'addresses.csv',
    about: 'Addresses of clients, customers, vendors and orders',
    table: s.addresses,
  },
  { file: 'lookup_values.csv', about: 'Lists set up under Data setup', table: s.lookupValues },
  { file: 'custom_field_definitions.csv', about: 'Custom field definitions', table: s.customFieldDefs },
  { file: 'tags.csv', about: 'Tags', table: s.tags },
  { file: 'tag_links.csv', about: 'Which record carries which tag', table: s.entityTags },
  {
    file: 'users.csv',
    about: 'People with a warehouse profile (no passwords or sign-in data)',
    table: s.users,
    omit: [
      'password_hash',
      'session_version',
      'failed_login_count',
      'locked_until',
      'last_login_at',
      'password_changed_at',
      'preferences',
    ],
  },
  { file: 'roles.csv', about: 'Roles', table: s.roles },
  { file: 'role_permissions.csv', about: 'Permissions of each role', table: s.rolePermissions },
  { file: 'user_roles.csv', about: 'Roles of each person', table: s.userRoles },
  { file: 'user_warehouses.csv', about: 'Warehouses of each person', table: s.userWarehouses },
  { file: 'user_clients.csv', about: 'Clients of each person', table: s.userClients },

  // Catalog
  { file: 'products.csv', about: 'Products', table: s.products },
  { file: 'product_pack_types.csv', about: 'Pack types of products', table: s.productPackTypes },
  { file: 'product_barcodes.csv', about: 'Barcodes of products', table: s.productBarcodes },
  { file: 'kit_components.csv', about: 'Kits: the components of each kit product', table: s.kitComponents },
  {
    file: 'product_replenishment_levels.csv',
    about: 'Replenishment levels per product and warehouse',
    table: s.productReplenishmentLevels,
  },
  {
    file: 'product_channel_allocations.csv',
    about: 'Stock shares per sales channel',
    table: s.productChannelAllocations,
  },
  { file: 'product_listings.csv', about: 'Channel listings of products', table: s.productListings },

  // Facility
  { file: 'locations.csv', about: 'Locations', table: s.locations },
  {
    file: 'location_product_capacity.csv',
    about: 'Product capacity of locations',
    table: s.locationProductCapacity,
  },
  { file: 'lp_types.csv', about: 'License plate types', table: s.lpTypes },
  {
    file: 'location_lp_capacity.csv',
    about: 'License plate capacity of locations',
    table: s.locationLpCapacity,
  },
  { file: 'license_plates.csv', about: 'License plates', table: s.licensePlates },
  { file: 'mobile_carts.csv', about: 'Mobile carts', table: s.mobileCarts },
  { file: 'mobile_cart_cells.csv', about: 'Cells of mobile carts', table: s.mobileCartCells },
  { file: 'shipment_packages.csv', about: 'Package types used for packing', table: s.shipmentPackages },
  {
    file: 'shipment_package_clients.csv',
    about: 'Package types per client',
    table: s.shipmentPackageClients,
  },
  {
    file: 'carrier_services.csv',
    about: 'Carrier services (names only, no account data)',
    table: s.carrierServices,
  },
  {
    file: 'carrier_packages.csv',
    about: 'Carrier package types (names only, no account data)',
    table: s.carrierPackages,
  },

  // Rules and setup
  { file: 'job_types.csv', about: 'Job types', table: s.jobTypes },
  { file: 'wave_rules.csv', about: 'Wave rules', table: s.waveRules },
  { file: 'algorithms.csv', about: 'Allocation and putaway algorithms', table: s.algorithms },
  { file: 'algorithm_rules.csv', about: 'Rules of each algorithm', table: s.algorithmRules },
  { file: 'workflows.csv', about: 'Workflow rules', table: s.workflows },
  { file: 'rate_shopping_presets.csv', about: 'Rate shopping presets', table: s.rateShoppingPresets },
  {
    file: 'rate_shopping_preset_services.csv',
    about: 'Carrier services of each rate shopping preset',
    table: s.rateShoppingPresetServices,
  },
  { file: 'printout_templates.csv', about: 'Printout templates', table: s.printoutTemplates },
  {
    file: 'printout_template_clients.csv',
    about: 'Printout templates per client',
    table: s.printoutTemplateClients,
  },
  {
    file: 'end_of_day_auto_close_rules.csv',
    about: 'Daily time each carrier setup closes its end of day',
    table: eodAutoCloseRules,
  },
  { file: 'vas_operations.csv', about: 'Value added service operations', table: s.vasOperations },
  { file: 'billing_contracts.csv', about: 'Client billing contracts', table: s.billingContracts },
  { file: 'billing_fees.csv', about: 'Fees of each billing contract', table: s.billingFees },
  { file: 'billing_fee_tiers.csv', about: 'Tiers of each fee', table: s.billingFeeTiers },

  // Inventory
  { file: 'inventory.csv', about: 'Inventory by location', table: s.inventory },
  { file: 'serial_numbers.csv', about: 'Serial numbers', table: s.serialNumbers },

  // Inbound
  { file: 'purchase_orders.csv', about: 'Purchase orders', table: s.purchaseOrders },
  { file: 'purchase_order_lines.csv', about: 'Purchase order lines', table: s.purchaseOrderLines },
  {
    file: 'purchase_order_serials.csv',
    about: 'Serial numbers expected on purchase orders',
    table: s.purchaseOrderSerials,
  },
  { file: 'receipts.csv', about: 'Receipts', table: s.receipts },

  // Outbound
  { file: 'orders.csv', about: 'Orders', table: s.shipmentOrders },
  { file: 'order_lines.csv', about: 'Order lines', table: s.orderLines },
  { file: 'order_line_shortages.csv', about: 'Shortages on order lines', table: s.orderLineShortages },
  {
    file: 'packing_in_progress.csv',
    about: 'Packing started and not finished: the packages and units saved so far, one row per order',
    table: packDrafts,
  },
  { file: 'shipments.csv', about: 'Shipments: one row per shipped package', table: s.shipments },
  { file: 'shipment_items.csv', about: 'Items in each shipped package', table: s.shipmentItems },
  { file: 'end_of_day_manifests.csv', about: 'End of day manifests', table: s.endOfDayManifests },
  { file: 'shipment_plans.csv', about: 'Shipment plans', table: s.shipmentPlans },
  { file: 'shipment_plan_orders.csv', about: 'Orders of each shipment plan', table: s.shipmentPlanOrders },

  // Returns
  { file: 'returns.csv', about: 'Returns', table: s.returnOrders },
  { file: 'return_lines.csv', about: 'Return lines', table: s.returnOrderLines },

  // Kitting and work
  { file: 'work_orders.csv', about: 'Work orders', table: s.workOrders },
  { file: 'work_order_components.csv', about: 'Components of work orders', table: s.workOrderComponents },
  { file: 'waves.csv', about: 'Waves', table: s.waves },
  { file: 'jobs.csv', about: 'Jobs', table: s.jobs },
  { file: 'job_orders.csv', about: 'Orders of each job', table: s.jobOrders },
  { file: 'tasks.csv', about: 'Warehouse tasks', table: s.tasks },
  { file: 'allocation_exceptions.csv', about: 'Allocation exceptions', table: s.allocationExceptions },

  // Counts
  { file: 'count_plans.csv', about: 'Count plans', table: s.countPlans },
  { file: 'count_plan_lines.csv', about: 'Lines of count plans', table: s.countPlanLines },
  { file: 'count_line_entries.csv', about: 'Counted quantities', table: s.countLineEntries },

  // Billing documents
  { file: 'billing_reports.csv', about: 'Billing reports', table: s.billingReports },
  { file: 'billing_report_lines.csv', about: 'Lines of billing reports', table: s.billingReportLines },

  // Notes and files (file contents are not in this export)
  { file: 'notes.csv', about: 'Notes on records', table: s.entityNotes },
  {
    file: 'files.csv',
    about: 'Uploaded files: name, type, size and owner (the files themselves are not included)',
    table: s.files,
    omit: ['storage_path'],
  },
  { file: 'attachments.csv', about: 'Which record each file is attached to', table: s.attachments },

  // Long histories, last
  { file: 'inventory_allocations.csv', about: 'Stock allocated to orders', table: s.inventoryAllocations },
  { file: 'serial_transactions.csv', about: 'History of serial numbers', table: s.serialTransactions },
  { file: 'missing_log.csv', about: 'Stock reported missing', table: s.missingLog },
  { file: 'inventory_snapshots.csv', about: 'Daily inventory snapshots', table: s.inventorySnapshots },
  {
    file: 'inventory_transactions.csv',
    about: 'Inventory transactions: every stock movement',
    table: s.inventoryTransactions,
  },
];

/** Tables of the warehouse schema that are never exported, with the reason. */
export const EXCLUDED_TABLES: Readonly<Record<string, string>> = {
  user_sessions: 'sign-in data',
  password_reset_tokens: 'sign-in data',
  rate_limits: 'internal',
  user_printers: 'printer tokens',
  user_grid_prefs: 'personal screen preferences',
  saved_views: 'personal screen preferences',
  screen_configs: 'screen setup',
  apps: 'add-on settings that hold secrets',
  notifications: 'personal notifications',
  audit_log: 'security log',
  change_log: 'change log',
  channel_connections: 'integration credentials',
  channel_location_mappings: 'integration setup',
  channel_methods: 'integration setup',
  channel_runs: 'integration log',
  channel_run_items: 'integration log',
  channel_missing_orders: 'integration log',
  carrier_connections: 'carrier credentials',
  carrier_connection_clients: 'carrier account setup',
  carrier_third_party_accounts: 'carrier account numbers',
  carrier_call_logs: 'carrier log',
  workflow_runs: 'run history',
  kit_inventory_stats: 'numbers worked out from inventory',
  code_sequences: 'internal counters',
  background_tasks: 'internal job table',
  import_batches: 'internal job table',
  import_rows: 'internal job table',
  scheduler_lease: 'internal job table',
  scheduler_task_runs: 'internal job table',
  user_profiles: 'sign-in link of each person (their role is in users.csv)',
  __tenant_migrations: 'internal record of database changes',
};

/** Listed tables that the schema file does not define: made by plain SQL, or defined in `@kitstak/db`. */
export const TABLES_OUTSIDE_SCHEMA_FILE: readonly string[] = [
  '__tenant_migrations',
  'eod_auto_close_rules',
  'pack_drafts',
  'scheduler_lease',
  'scheduler_task_runs',
  'user_profiles',
];

/** A column name that must never be exported, whatever table it is on. */
export const SECRET_COLUMN = /secret|token|password|credential|api_?key|_enc$|hash$/i;

export interface ExportColumns {
  readonly name: string;
  /** Exported columns, keyed by their database name. */
  readonly columns: Readonly<Record<string, PgColumn>>;
  /** Primary key columns (database names): the reading order and the paging cursor. */
  readonly key: readonly string[];
}

/** The exported columns and the primary key of a table, read from its Drizzle definition. */
export function exportColumnsOf(entry: ExportTable): ExportColumns {
  const config = getTableConfig(entry.table);
  const omit = new Set(entry.omit ?? []);
  const columns: Record<string, PgColumn> = {};
  for (const column of config.columns) if (!omit.has(column.name)) columns[column.name] = column;
  const composite = config.primaryKeys[0]?.columns.map((c) => c.name);
  const key = composite ?? config.columns.filter((c) => c.primary).map((c) => c.name);
  if (key.length === 0) throw new Error(`No primary key on ${config.name}`);
  for (const name of key)
    if (!columns[name]) throw new Error(`Key column ${name} of ${config.name} is omitted`);
  return { name: config.name, columns, key };
}

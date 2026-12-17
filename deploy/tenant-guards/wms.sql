-- After runtime.sql. Only the provisioning owner installs policies, including for new tenants.
-- Registry metadata supports the Better Auth membership picker before a tenant is selected.
GRANT SELECT ON core.wms_tenants TO kitstak_auth, kitstak_scoped;
DROP POLICY IF EXISTS warehouse_picker ON core.wms_tenants;
CREATE POLICY warehouse_picker ON core.wms_tenants FOR SELECT TO kitstak_auth USING (status='active'
  AND EXISTS (SELECT FROM core.member m WHERE m.organization_id=wms_tenants.org_id
    AND m.user_id=nullif(current_setting('core.actor_id',true),'')::uuid));

-- Stamp the same transaction that the postgres-js tenant handle uses for its statement.
-- No dynamic SQL, and no fallback from an unknown warehouse to the platform warehouse.
CREATE OR REPLACE FUNCTION core.scope_warehouse(warehouse text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE target uuid;
BEGIN
  SELECT org_id INTO STRICT target FROM core.wms_tenants
    WHERE schema_name=warehouse AND status='active';
  PERFORM set_config('core.org_id',target::text,true);
  -- Caller sets search_path in the same statement. The secure path above is function-local.
END;
$$;
REVOKE ALL ON FUNCTION core.scope_warehouse(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.scope_warehouse(text) TO kitstak_wms;

DO $warehouses$
DECLARE
  ns text;
  tbl text;
  rule text;
  policy text;
BEGIN
  FOR ns IN SELECT nspname FROM pg_namespace WHERE nspname ~ '^wms(_[0-9a-f]{32})?$' LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.scheduler_lease (
    name TEXT PRIMARY KEY NOT NULL,
    owner TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL
  )',ns);
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.scheduler_task_runs (
    task_key TEXT PRIMARY KEY NOT NULL,
    last_started_at TEXT,
    last_finished_at TEXT,
    last_status TEXT,
    last_message TEXT,
    run_count INTEGER NOT NULL DEFAULT 0
  )',ns);
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.pack_drafts (
    order_id TEXT PRIMARY KEY NOT NULL,
    station_id TEXT,
    state TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  )',ns);
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.eod_auto_close_rules (
    id TEXT PRIMARY KEY NOT NULL,
    warehouse_id TEXT NOT NULL,
    carrier_connection_id TEXT NOT NULL,
    cutoff_time TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    last_run_date TEXT,
    last_run_at TEXT,
    last_result TEXT,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )',ns);
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS eod_auto_close_conn_idx ON %I.eod_auto_close_rules (warehouse_id, carrier_connection_id)',ns);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO kitstak_scoped',ns);
    EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO kitstak_wms',ns);
    rule := format('EXISTS (SELECT FROM core.wms_tenants WHERE status=''active'' AND schema_name=%L AND org_id=nullif(current_setting(''core.org_id'',true),'''')::uuid)',ns);
    FOR tbl IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=ns AND c.relkind IN ('r','p') LOOP
      EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',ns,tbl);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO kitstak_wms',ns,tbl);
      IF tbl IN ('shipment_orders','shipments','purchase_order_lines','count_plan_lines','count_plans','kit_inventory_stats','user_roles','user_clients','roles','role_permissions','work_orders','purchase_orders','products','inventory','warehouses','clients','receipts','locations','users','user_profiles','vendors','kit_components','kits','order_lines','work_order_lines') THEN
        EXECUTE format('GRANT SELECT ON %I.%I TO kitstak_scoped',ns,tbl);
      END IF;
      IF tbl IN ('billing_reports','billing_report_lines') THEN
        EXECUTE format('GRANT SELECT ON %I.%I TO kitstak_ledger',ns,tbl);
      END IF;
      IF tbl='billing_report_lines' THEN
        EXECUTE format('GRANT SELECT ON %I.%I TO kitstak_pulse',ns,tbl);
      END IF;
      IF tbl IN ('billing_fees','billing_contracts') THEN
        EXECUTE format('GRANT SELECT ON %I.%I TO kitstak_projects',ns,tbl);
      END IF;
      FOREACH policy IN ARRAY ARRAY['warehouse_allow','warehouse_limit'] LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I',policy,ns,tbl);
        EXECUTE format('CREATE POLICY %I ON %I.%I AS %s TO kitstak_scoped USING (%s) WITH CHECK (%s)',
          policy,ns,tbl,CASE WHEN policy='warehouse_allow' THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,rule,rule);
      END LOOP;
    END LOOP;
  END LOOP;
END
$warehouses$;

-- Scheduling discovers the active schema names, then opens a scoped handle per job.
CREATE OR REPLACE FUNCTION core.scheduler_warehouses() RETURNS TABLE(schema_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT w.schema_name FROM core.wms_tenants w WHERE w.status='active'
    AND to_regnamespace(w.schema_name) IS NOT NULL ORDER BY w.created_at
$$;
REVOKE ALL ON FUNCTION core.scheduler_warehouses() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.scheduler_warehouses() TO kitstak_wms;

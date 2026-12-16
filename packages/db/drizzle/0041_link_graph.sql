-- One graph over the installed applications. Keep native keys for endpoint
-- lookups and the source identity for removal. Never copy business data.
CREATE FUNCTION core.link_sources(tenant uuid)
RETURNS TABLE(store text, edge_id uuid, a_type text, a_key text,
              b_type text, b_key text, kind text, touched timestamptz)
LANGUAGE plpgsql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 RETURN QUERY SELECT 'core',id,from_type,from_id,to_type,to_id,relation,updated_at
  FROM core.record_links WHERE org_id=tenant;
 IF to_regclass('pulse.job_links') IS NOT NULL THEN
  -- Work orders are already projected atomically into record_links by Pulse
  -- 0024. Include the source too so cleanup goes through the owning trigger.
  RETURN QUERY SELECT 'pulse',id,'pulse_job',job_id::text,target_type,target_id,'related',updated_at
   -- Program and build entries cache Core bills_to metadata. Pulse sync
   -- refreshes or removes those mirrors and owns their imports_time flag.
   FROM pulse.job_links WHERE org_id=tenant AND target_type NOT IN ('pm_program','pm_build');
 END IF;
 IF to_regclass('pm.integration_links') IS NOT NULL THEN
  RETURN QUERY SELECT 'pm',id,CASE WHEN project_id IS NULL THEN 'pm_task' ELSE 'pm_project' END,
   coalesce(project_id,task_id)::text,
   CASE WHEN target_type='wms_order' THEN 'wms_shipment_order' ELSE target_type END,
   target_id,'related',created_at FROM pm.integration_links WHERE org_id=tenant;
 END IF;
 IF to_regclass('crm.customer_links') IS NOT NULL THEN
  RETURN QUERY SELECT 'account',item_id,'crm_account',item_id::text,'core_customer',
   core_customer_id::text,'belongs_to',NULL::timestamptz FROM crm.customer_links WHERE org_id=tenant;
 END IF;
 IF to_regclass('crm.core_item_links') IS NOT NULL THEN
  RETURN QUERY SELECT 'catalog',item_id,'crm_item',item_id::text,'core_item',
   core_item_id::text,'related',NULL::timestamptz FROM crm.core_item_links WHERE org_id=tenant;
 END IF;
END $$;
--> statement-breakpoint
-- One logical edge per tenant, endpoint pair and relation. Match the direction
-- used by normalizeEdge. Owner-specific extensions (such as imports_time)
-- remain private to their app. Do not expose these IDs to end users.
CREATE FUNCTION core.link_graph(tenant uuid)
RETURNS TABLE(from_type text, from_id uuid, to_type text, to_id uuid, relation text)
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH edges AS (
  SELECT a_type,core.record_uuid(tenant,a_type,a_key) a,
         b_type,core.record_uuid(tenant,b_type,b_key) b,kind
   FROM core.link_sources(tenant)
 ), oriented AS (
  SELECT *,kind IN ('related','belongs_to') AND
    (left(a_type,3)<>'pm_',a_type,a) > (left(b_type,3)<>'pm_',b_type,b) AS flip
   FROM edges
 )
 SELECT DISTINCT CASE WHEN flip THEN b_type ELSE a_type END,CASE WHEN flip THEN b ELSE a END,
    CASE WHEN flip THEN a_type ELSE b_type END,CASE WHEN flip THEN a ELSE b END,kind
 FROM oriented
$$;
--> statement-breakpoint
-- Only a physically missing endpoint in an installed, readable schema proves
-- an orphan. Retain soft-deleted records, absent modules and unmapped tenants.
-- row_security=off raises rather than mistaking policy-filtered data for deletion.
CREATE FUNCTION core.prune_dead_links(tenant uuid) RETURNS integer
LANGUAGE plpgsql STRICT SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE
 warehouse text;
 target record;
 checks text := 'false';
 removed integer := 0;
 n integer;
 stale record;
BEGIN
 IF current_setting('transaction_isolation') NOT IN ('repeatable read','serializable') THEN
  RAISE EXCEPTION 'Link reconciliation requires a stable snapshot';
 END IF;
 SELECT schema_name INTO warehouse FROM core.wms_tenants WHERE org_id=tenant AND status='active';
 IF warehouse !~ '^wms(_[0-9a-f]{32})?$' THEN RAISE EXCEPTION 'Unexpected warehouse schema'; END IF;
 FOR target IN SELECT * FROM (VALUES
    ('core_customer','core','customers','id'),('core_item','core','items','id'),
    ('crm_account','crm','items','id'),('crm_deal','crm','items','id'),('crm_item','crm','items','id'),
    ('pm_project','pm','projects','id'),('pm_program','pm','projects','id'),
    ('pm_task','pm','tasks','id'),('pm_build','pm','builds','task_id'),
    ('pm_variant','pm','program_variants','id'),('pulse_job','pulse','jobs','id'),
    ('ledger_invoice','ledger','invoices','id'),('ledger_close_task','ledger','close_tasks','id'),
    ('wms_work_order',warehouse,'work_orders','id'),('wms_product',warehouse,'products','id'),
    ('wms_shipment_order',warehouse,'shipment_orders','id'),('wms_client',warehouse,'clients','id'),
    ('wms_receipt',warehouse,'purchase_orders','id'),('wms_count',warehouse,'count_plans','id')
 ) AS endpoints(tag,ns,tbl,pk)
 LOOP
  IF target.ns IS NULL OR to_regclass(format('%I.%I',target.ns,target.tbl)) IS NULL THEN CONTINUE; END IF;
  checks := checks || format(' OR (e.tag=%L AND NOT EXISTS
    (SELECT FROM %I.%I t WHERE %s t.%I=%s))',target.tag,target.ns,target.tbl,
    CASE WHEN target.ns=warehouse THEN '' ELSE 't.org_id=$1 AND' END,target.pk,
    CASE WHEN target.ns=warehouse THEN 'e.key' ELSE 'core.record_uuid($1,e.tag,e.key)' END);
 END LOOP;
 -- Only remove edges, never a parent. Give imports a full day to finish.
 -- The two CRM bridges have no timestamps. The item bridge is protected by
 -- composite FKs, the account bridge needs a check on the CRM end only.
 FOR stale IN EXECUTE format('SELECT s.* FROM core.link_sources($1) s
    WHERE s.touched < now()-interval ''1 day'' AND EXISTS (
      SELECT FROM (VALUES(s.a_type,s.a_key),(s.b_type,s.b_key)) e(tag,key) WHERE %s)
    ORDER BY (s.store=''pulse'') DESC,s.edge_id LIMIT 500',checks) USING tenant
 LOOP
  IF stale.store='pulse' THEN
   DELETE FROM pulse.job_links WHERE id=stale.edge_id AND org_id=tenant;
  ELSIF stale.store='pm' THEN
   DELETE FROM pm.integration_links WHERE id=stale.edge_id AND org_id=tenant;
  ELSE
   DELETE FROM core.record_links WHERE id=stale.edge_id AND org_id=tenant;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed+n;
 END LOOP;
 IF to_regclass('crm.items') IS NOT NULL AND to_regclass('crm.customer_links') IS NOT NULL THEN
  DELETE FROM crm.customer_links l WHERE l.org_id=tenant AND NOT EXISTS (
   SELECT FROM crm.items i WHERE i.org_id=tenant AND i.id=l.item_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed+n;
 END IF;
 RETURN removed;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.prune_dead_links(uuid), core.link_sources(uuid), core.link_graph(uuid) FROM PUBLIC;

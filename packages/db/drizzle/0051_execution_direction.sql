-- Pulse owns execution links. A reverse edge would evade both the projection
-- trigger and the one-job-per-work-order index. Stop on any historical conflict
-- instead of guessing the source or silently deleting a relationship.
ALTER TABLE core.record_links ADD CONSTRAINT execution_link_direction
 CHECK (NOT (from_type='wms_work_order' AND to_type='pulse_job' AND relation='related'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION core.prune_dead_links(tenant uuid) RETURNS integer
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
  -- The warehouse keeps native text keys. UUID spellings must match in
  -- the same domain as the graph. Opaque keys remain case sensitive.
  IF target.ns=warehouse THEN
   checks := checks || format(' OR (e.tag=%L AND NOT EXISTS
     (SELECT FROM %I.%I t WHERE core.record_uuid($1,e.tag,t.%I)=core.record_uuid($1,e.tag,e.key)))',
     target.tag,target.ns,target.tbl,target.pk);
  ELSE
   checks := checks || format(' OR (e.tag=%L AND NOT EXISTS
     (SELECT FROM %I.%I t WHERE t.org_id=$1 AND t.%I=core.record_uuid($1,e.tag,e.key)))',
     target.tag,target.ns,target.tbl,target.pk);
  END IF;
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

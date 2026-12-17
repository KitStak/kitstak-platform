-- Statement-level invalidations avoid copying customer, payroll or invoice data.
-- A bulk write emits at most one feed change per affected organization per table.
CREATE FUNCTION core.capture_feed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE tenant uuid; source_app text:=TG_ARGV[0]; receivers text[]:=string_to_array(TG_ARGV[1],' ');
        event uuid; kind text:=source_app||'_feed.invalidated.v1'; orgs uuid[];
BEGIN
 IF TG_LEVEL<>'STATEMENT' OR TG_WHEN<>'AFTER' THEN RAISE EXCEPTION 'Invalid feed trigger'; END IF;
 IF source_app='wms' THEN
   SELECT array_agg(org_id) INTO orgs FROM core.wms_tenants
   WHERE schema_name=TG_TABLE_SCHEMA AND status='active' AND EXISTS(SELECT FROM affected);
 ELSE
   SELECT array_agg(DISTINCT org_id) INTO orgs FROM affected;
 END IF;
 FOR tenant IN SELECT id FROM core.organization WHERE id=ANY(orgs) ORDER BY id LOOP
   event:=gen_random_uuid();
   INSERT INTO core.event_outbox(id,org_id,kind,source,entity_id,body)
   VALUES(event,tenant,kind,source_app,tenant::text,
    jsonb_build_object('type',kind,'source',source_app,'tenantId',tenant,'eventId',event,
    'entityType',source_app||'_feed','entityId',tenant,'entityVersion',null,'actorId',null,
    'occurredAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'payload',jsonb_build_object('table',TG_TABLE_NAME,'operation',TG_OP)));
   INSERT INTO core.event_deliveries(org_id,event_id,consumer)
   SELECT tenant,event,c FROM unnest(receivers) c WHERE c='portal' OR EXISTS
   (SELECT FROM core.entitlements WHERE org_id=tenant AND module=c AND revoked_at IS NULL);
 END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.capture_feed() FROM PUBLIC;
--> statement-breakpoint
-- Migrations run Core before Projects, Pulse, Crew and Ledger. Re-run when their schemas exist.
CREATE FUNCTION core.install_feeds(warehouse text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE r record; t text; s text; op text; targets text[];
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('crm','crm','items','projects crew wms ledger'),
 ('crm','crm','customer_links','wms ledger'),
 ('wms','wms','receipts purchase_order_lines purchase_orders','projects ledger crm'),
 ('wms','wms','count_plans count_plan_lines','projects'),
 ('wms','wms','billing_reports billing_report_lines vas_operations shipments shipment_orders shipment_packages','pulse projects crm'),
 ('wms','wms','clients products','portal projects ledger crm pulse'),
 ('wms','wms','work_orders warehouses users','projects crm portal crew'),
 ('projects','pm','program_ledger program_closes program_settings','ledger crm wms portal'),
 ('projects','pm','builds build_schedules build_schedule_lines','crew'),
 ('projects','pm','tasks projects','crm wms portal'),
 ('pulse','pulse','sites labor_classes jobs standards job_plans','crew crm wms projects portal'),
 ('pulse','pulse','fact_days job_stats revenue_entries production_entries job_prices periods','ledger projects portal crm wms'),
 ('crew','crew','week_approvals time_days agency_submissions','pulse ledger'),
 ('crew','crew','person_wages labor_classes','pulse'),
 ('crew','crew','people time_off_requests person_certifications person_skills','wms projects portal'),
 ('ledger','ledger','periods','pulse'),
 ('ledger','ledger','invoices payments payment_applications','crm'),
 ('portal','core','customers vendors items','crm ledger crew wms projects pulse'),
 ('portal','core','entitlements','portal crm wms projects pulse crew ledger'),
 ('portal','core','record_links','projects pulse crm')
 ) AS routes(app,ns,tables,consumers) LOOP
  IF r.ns='wms' THEN
   SELECT array_agg(schema_name) INTO targets FROM core.wms_tenants WHERE status='active'
   AND (warehouse IS NULL OR schema_name=warehouse)
   AND (schema_name='wms' OR schema_name='wms_'||replace(org_id::text,'-',''));
  ELSIF warehouse IS NULL THEN targets:=ARRAY[r.ns]; ELSE CONTINUE; END IF;
  FOREACH s IN ARRAY coalesce(targets,ARRAY[]::text[]) LOOP
   FOREACH t IN ARRAY string_to_array(r.tables,' ') LOOP
    IF to_regclass(format('%I.%I',s,t)) IS NULL THEN CONTINUE; END IF;
    FOREACH op IN ARRAY ARRAY['INSERT','UPDATE','DELETE'] LOOP
     IF EXISTS(SELECT FROM pg_trigger WHERE tgrelid=to_regclass(format('%I.%I',s,t))
       AND tgname='kitstak_feed_'||lower(op) AND tgfoid='core.capture_feed()'::regprocedure
       AND tgargs=convert_to(r.app,'UTF8')||decode('00','hex')||convert_to(r.consumers,'UTF8')||decode('00','hex')) THEN CONTINUE; END IF;
     EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER %s ON %I.%I REFERENCING %s TABLE AS affected FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed(%L,%L)',
      'kitstak_feed_'||lower(op),op,s,t,CASE WHEN op='DELETE' THEN 'OLD' ELSE 'NEW' END,r.app,r.consumers);
    END LOOP;
   END LOOP;
  END LOOP;
 END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_feeds(text) FROM PUBLIC;
--> statement-breakpoint
SELECT core.install_feeds();
--> statement-breakpoint
CREATE FUNCTION core.install_warehouse_feed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_RELID<>'core.wms_tenants'::regclass THEN RAISE EXCEPTION 'Unexpected feed source'; END IF;
 IF NEW.status='active' THEN PERFORM core.install_feeds(NEW.schema_name); END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.install_warehouse_feed() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER warehouse_feed AFTER INSERT OR UPDATE OF status ON core.wms_tenants
 FOR EACH ROW EXECUTE FUNCTION core.install_warehouse_feed();

DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='crew_app') THEN RETURN; END IF;
 GRANT SELECT ON core.event_deliveries,core.event_outbox TO crew_app;
 GRANT UPDATE(available_at,attempts,processed_at,parked_at,reason) ON core.event_deliveries TO crew_app;
 CREATE POLICY crew_feed_read ON core.event_outbox FOR SELECT TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND (source,kind) IN (('crm','crm_feed.invalidated.v1'),('wms','wms_feed.invalidated.v1'),('pulse','pulse_feed.invalidated.v1'),('projects','projects_feed.invalidated.v1')));
 CREATE POLICY crew_receipts ON core.event_deliveries FOR ALL TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew')
 WITH CHECK(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew');
END $$;

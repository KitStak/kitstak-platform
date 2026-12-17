DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 GRANT SELECT ON core.event_deliveries,core.event_outbox TO pulse_app;
 GRANT UPDATE(available_at,attempts,processed_at,parked_at,reason) ON core.event_deliveries TO pulse_app;
 CREATE POLICY pulse_feed_read ON core.event_outbox FOR SELECT TO pulse_app
 USING(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND (source,kind) IN (('wms','wms_feed.invalidated.v1'),('crew','crew_feed.invalidated.v1'),('ledger','ledger_feed.invalidated.v1')));
END $$;

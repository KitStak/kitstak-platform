DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 GRANT SELECT ON core.event_deliveries,core.event_outbox TO ledger_app;
 GRANT UPDATE(available_at,attempts,processed_at,parked_at,reason) ON core.event_deliveries TO ledger_app;
 CREATE POLICY ledger_feed_read ON core.event_outbox FOR SELECT TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND (source,kind) IN (('projects','projects_feed.invalidated.v1')));
END $$;
--> statement-breakpoint
CREATE TRIGGER kitstak_feed_insert AFTER INSERT ON ledger.bills
 REFERENCING NEW TABLE AS affected
 FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('ledger','pulse');
--> statement-breakpoint
CREATE TRIGGER kitstak_feed_update AFTER UPDATE ON ledger.bills
 REFERENCING NEW TABLE AS affected
 FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('ledger','pulse');
--> statement-breakpoint
CREATE TRIGGER kitstak_feed_delete AFTER DELETE ON ledger.bills
 REFERENCING OLD TABLE AS affected
 FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('ledger','pulse');

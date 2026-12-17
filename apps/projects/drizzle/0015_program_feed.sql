-- Program billing consumes posted output as well as charges, settings and closes.
CREATE TRIGGER kitstak_feed_insert AFTER INSERT ON pm.build_output
 REFERENCING NEW TABLE AS affected FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('projects','ledger');
--> statement-breakpoint
CREATE TRIGGER kitstak_feed_update AFTER UPDATE ON pm.build_output
 REFERENCING NEW TABLE AS affected FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('projects','ledger');
--> statement-breakpoint
CREATE TRIGGER kitstak_feed_delete AFTER DELETE ON pm.build_output
 REFERENCING OLD TABLE AS affected FOR EACH STATEMENT EXECUTE FUNCTION core.capture_feed('projects','ledger');

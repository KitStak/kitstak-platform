-- TRUNCATE skips both row-level projection triggers and deferred integrity
-- checks. Only allow removal through ordinary DML, including for a whole
-- tenant. The derived index must never be truncated independently either.
CREATE FUNCTION core.reject_link_truncate() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 RAISE EXCEPTION 'Remove links through their owning records so both sides stay consistent'
   USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER preserve_link_pairs BEFORE TRUNCATE ON core.record_links
 FOR EACH STATEMENT EXECUTE FUNCTION core.reject_link_truncate();
--> statement-breakpoint
CREATE TRIGGER preserve_link_pairs BEFORE TRUNCATE ON core.link_owners
 FOR EACH STATEMENT EXECUTE FUNCTION core.reject_link_truncate();
--> statement-breakpoint
-- Existing installations may have Pulse. New installations add Pulse later.
DO $$
BEGIN
 IF to_regclass('pulse.job_links') IS NOT NULL THEN
  CREATE TRIGGER preserve_link_pairs BEFORE TRUNCATE ON pulse.job_links
   FOR EACH STATEMENT EXECUTE FUNCTION core.reject_link_truncate();
 END IF;
END $$;

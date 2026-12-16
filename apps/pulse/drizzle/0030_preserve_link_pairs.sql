-- Install the statement guard if Pulse arrived after Core 0049.
DO $$
BEGIN
 IF to_regprocedure('core.reject_link_truncate()') IS NOT NULL AND NOT EXISTS (
   SELECT FROM pg_trigger WHERE tgrelid='pulse.job_links'::regclass AND tgname='preserve_link_pairs'
 ) THEN
  CREATE TRIGGER preserve_link_pairs BEFORE TRUNCATE ON pulse.job_links
   FOR EACH STATEMENT EXECUTE FUNCTION core.reject_link_truncate();
 END IF;
END $$;

-- Core migrates ahead of the business tables on a new installation.
DO $$
BEGIN
 IF to_regprocedure('core.install_feeds(text)') IS NOT NULL THEN
   PERFORM core.install_feeds();
 END IF;
END $$;

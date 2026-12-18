-- Core can migrate before this app exists on a fresh database.
DO $$
BEGIN
 IF to_regprocedure('core.install_audit_sources(text)') IS NOT NULL THEN
   PERFORM core.install_audit_sources();
 END IF;
END $$;

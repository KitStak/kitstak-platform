-- Attach this source on a fresh install where Core migrated before the app.
DO $$
BEGIN
 IF to_regprocedure('core.install_link_owners()') IS NOT NULL THEN
  PERFORM core.install_link_owners();
 END IF;
END $$;

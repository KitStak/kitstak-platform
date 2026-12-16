-- T-08, 2026-12-16. Only after reverting the readers and pausing exports.
-- Run with psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f scripts/0024_export_policy_reverse.sql
-- Preserves task history and files. If re-applied, old exports require regeneration.
BEGIN;
DO $rollback$
DECLARE tenant text; affected integer;
BEGIN
  FOR tenant IN SELECT nspname FROM pg_namespace
    WHERE nspname ~ '^wms(_[a-f0-9]{32})?$'
  LOOP
    IF to_regclass(format('%I.__tenant_migrations', tenant)) IS NOT NULL THEN
      EXECUTE format('DELETE FROM %I.__tenant_migrations WHERE name = $1',tenant)
        USING '0024_export_policy';
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected > 0 THEN
        RAISE NOTICE 'Reverting export policy for %',tenant;
        EXECUTE format('ALTER TABLE %I.background_tasks DROP COLUMN IF EXISTS export_policy',tenant);
      END IF;
    END IF;
  END LOOP;
END
$rollback$;
COMMIT;

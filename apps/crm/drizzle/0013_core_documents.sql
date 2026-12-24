-- Files on items and updates move to the shared documents service (CORE-16, core 0067_documents).
-- Uses core.document_files. The CRM runner goes before the core runner, so on an empty database that
-- table is not there yet: nothing here needs it to exist, and the grant is then made by the guard runner.
-- crm.files stays: it is the CRM record of what a file is attached to (board, item, update, column).
-- A new file's bytes are the row with the same id in core.document_files. A file uploaded before this
-- keeps its storage_key and stays in the object store, which this script cannot reach.
--   1. crm_app may read and write only CRM files of the active organization. The role is made by
--      deploy/tenant-guards/stage.sql, so on a database where that runs later the guard runner
--      (deploy/tenant-guards/runtime.sql) makes the same grant.
--   2. A file has exactly one home: a storage_key, or its row in core.document_files.
--   3. A file row that is deleted for good, also with its item, board or organization, takes its row in
--      core.document_files with it, because a core table cannot cascade from an app's table.
-- Safe to run again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'crm_app')
    OR to_regclass('core.document_files') IS NULL THEN
    RAISE NOTICE 'crm 0013: role crm_app or core.document_files is missing, the guard runner makes the grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO crm_app;
  DROP POLICY IF EXISTS crm_documents ON core.document_files;
  CREATE POLICY crm_documents ON core.document_files FOR ALL TO crm_app
    USING (app = 'crm' AND org_id = nullif(current_setting('crm.org_id', true), '')::uuid)
    WITH CHECK (app = 'crm' AND org_id = nullif(current_setting('crm.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
ALTER TABLE crm.files ALTER COLUMN storage_key DROP NOT NULL;
--> statement-breakpoint
-- Both functions run as the writer of crm.files (no SECURITY DEFINER), so nobody gains a way around
-- the policies of core.document_files.
CREATE OR REPLACE FUNCTION crm.files_one_home() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- Between the CRM runner and the core runner the table may be missing. The earlier release keeps
  -- storing files in the object store meanwhile, and must not be refused.
  IF NEW.storage_key IS NOT NULL AND to_regclass('core.document_files') IS NULL THEN
    RETURN NULL;
  END IF;
  IF (NEW.storage_key IS NULL) <> EXISTS (
    SELECT FROM core.document_files d
     WHERE d.id = NEW.id AND d.app = 'crm' AND d.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'crm.files %: a file has a storage_key or a row in core.document_files, not both and not neither', NEW.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'files_one_home';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS files_one_home ON crm.files;
--> statement-breakpoint
CREATE TRIGGER files_one_home AFTER INSERT OR UPDATE OF id, org_id, storage_key ON crm.files
  FOR EACH ROW EXECUTE FUNCTION crm.files_one_home();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION crm.files_delete_document() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM core.document_files d WHERE d.id = OLD.id AND d.app = 'crm' AND d.org_id = OLD.org_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS files_delete_document ON crm.files;
--> statement-breakpoint
CREATE TRIGGER files_delete_document AFTER DELETE ON crm.files
  FOR EACH ROW WHEN (OLD.storage_key IS NULL) EXECUTE FUNCTION crm.files_delete_document();

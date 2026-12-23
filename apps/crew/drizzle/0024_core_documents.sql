-- Crew files move to the shared documents service (CORE-16, core 0067_documents): card copies,
-- punch photos and payroll files. Needs core.document_files: run the core runner first
-- (docs/DEPLOYMENT.md).
--   1. crew_app may read and write only Crew's files of the active organization.
--   2. The two foreign keys into crew.attachments go, because a new file is no longer a row there.
--      Crew keeps both links in code: a punch photo and a payroll file are stored in the same
--      transaction as the row that points at them.
--   3. While the earlier release still runs, every file it writes to crew.attachments is copied
--      forward and every file it deletes there is deleted here, so nothing is lost and nothing a
--      person removed is kept between this migration and the deploy of the code that reads the core
--      table.
--   4. The files that exist are copied once, keeping their ids, so punches.photo_id,
--      payroll_exports.file_attachment_id and person_certifications.card_attachment_id keep
--      pointing at the same file. Safe to run again.
-- crew.attachments is left in place and is not written by the new code. A later release drops the
-- table. It must drop the table (or the two triggers first), never empty it row by row: a row
-- deleted there is deleted from core.document_files by the trigger below.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'crew_app') THEN
    RAISE NOTICE 'crew 0024: role crew_app is missing, nothing to grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO crew_app;
  DROP POLICY IF EXISTS crew_documents ON core.document_files;
  CREATE POLICY crew_documents ON core.document_files FOR ALL TO crew_app
    USING (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid)
    WITH CHECK (app = 'crew' AND org_id = nullif(current_setting('crew.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
ALTER TABLE crew.punches DROP CONSTRAINT IF EXISTS punches_photo_id_fkey;
--> statement-breakpoint
ALTER TABLE crew.payroll_exports DROP CONSTRAINT IF EXISTS payroll_exports_file_attachment_id_fkey;
--> statement-breakpoint
-- Runs as the writer of crew.attachments (no SECURITY DEFINER): crew_app passes its own policy,
-- and nobody gains a way around it. A file kept outside the row (storage 'blob', which no release
-- ever wrote) has no bytes to copy and is left where it is.
CREATE OR REPLACE FUNCTION crew.attachments_copy_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM core.document_files d
     WHERE d.id = OLD.id AND d.app = 'crew' AND d.org_id = OLD.org_id;
    RETURN NULL;
  END IF;
  IF NEW.storage <> 'db' OR NEW.data IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, expires_at, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, 'crew', NEW.owner_type,
    CASE WHEN NEW.owner_id IS NOT NULL THEN NEW.owner_type END, NEW.owner_id::text,
    coalesce(nullif(left(regexp_replace(NEW.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    CASE WHEN lower(btrim(split_part(NEW.content_type, ';', 1))) ~ '^[a-z0-9][a-z0-9.+-]{0,60}/[a-z0-9][a-z0-9.+-]{0,90}$'
         THEN lower(btrim(split_part(NEW.content_type, ';', 1))) ELSE 'application/octet-stream' END,
    octet_length(NEW.data), encode(sha256(NEW.data), 'hex'),
    'db', NEW.data, NEW.uploaded_by, NEW.expires_at, NEW.created_at, NEW.updated_at
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION crew.attachments_copy_forward() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'crew_app') THEN
    GRANT EXECUTE ON FUNCTION crew.attachments_copy_forward() TO crew_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS attachments_copy_forward ON crew.attachments;
--> statement-breakpoint
CREATE TRIGGER attachments_copy_forward AFTER INSERT OR DELETE ON crew.attachments
  FOR EACH ROW EXECUTE FUNCTION crew.attachments_copy_forward();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  outside bigint;
  copied bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE a.storage <> 'db' OR a.data IS NULL)
    INTO found, outside FROM crew.attachments a;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, expires_at, created_at, updated_at)
  SELECT
    a.id, a.org_id, 'crew', a.owner_type,
    CASE WHEN a.owner_id IS NOT NULL THEN a.owner_type END, a.owner_id::text,
    coalesce(nullif(left(regexp_replace(a.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    CASE WHEN lower(btrim(split_part(a.content_type, ';', 1))) ~ '^[a-z0-9][a-z0-9.+-]{0,60}/[a-z0-9][a-z0-9.+-]{0,90}$'
         THEN lower(btrim(split_part(a.content_type, ';', 1))) ELSE 'application/octet-stream' END,
    octet_length(a.data), encode(sha256(a.data), 'hex'),
    'db', a.data, a.uploaded_by, a.expires_at, a.created_at, a.updated_at
  FROM crew.attachments a
  WHERE a.storage = 'db' AND a.data IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'crew 0024: % files in crew.attachments, % copied to core.document_files, % already there, % kept outside the row and left.',
    found, copied, found - outside - copied, outside;
END $$;

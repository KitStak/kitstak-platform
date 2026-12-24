-- Files on tasks and projects move to the shared documents service (CORE-16, core 0067_documents).
-- Needs core.document_files: run the core runner first (docs/DEPLOYMENT.md).
-- pm.attachments stays: it is the Projects record of what a file is attached to (project, task,
-- comment, name), which the catalog, the export and task moves read. The file itself, its checksum
-- and its bytes are the row with the same id in core.document_files.
--   1. pm_app may read and write only Projects files of the active organization. The role is made by
--      deploy/tenant-guards/stage.sql, so on a database where that runs later the guard runner
--      (deploy/tenant-guards/runtime.sql) makes the same grant.
--   2. While the earlier release still runs, a file it writes with its bytes in pm.attachments is
--      copied to the service, and one it puts away or brings back is put away or brought back there.
--      This part goes when pm.attachments.data goes.
--   3. A file row that is deleted for good, also with its task, project or organization, takes its
--      file with it. This part stays, because a core table cannot cascade from an app's table.
--   4. The files that exist are copied once, keeping their ids. Safe to run again.
-- A file kept in the public Blob store (storage 'blob') has no bytes here. It is left where it is and
-- keeps opening from there.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_app') THEN
    RAISE NOTICE 'projects 0020: role pm_app is missing, the guard runner makes the grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO pm_app;
  DROP POLICY IF EXISTS projects_documents ON core.document_files;
  CREATE POLICY projects_documents ON core.document_files FOR ALL TO pm_app
    USING (app = 'projects' AND org_id = nullif(current_setting('pm.org_id', true), '')::uuid)
    WITH CHECK (app = 'projects' AND org_id = nullif(current_setting('pm.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
-- What an earlier release stored as the type is the sender's word. One that does not read as a type
-- becomes a plain download. The service never shows a page or a script in place, whatever this says.
CREATE OR REPLACE FUNCTION pm.attachment_type(sent text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN t ~ '^[a-z0-9][a-z0-9.+-]{0,60}/[a-z0-9][a-z0-9.+-]{0,90}$' THEN t
              ELSE 'application/octet-stream' END
    FROM (SELECT lower(btrim(split_part(coalesce(sent, ''), ';', 1))) AS t) s
$$;
--> statement-breakpoint
-- Runs as the writer of pm.attachments (no SECURITY DEFINER), so nobody gains a way around the
-- policies of core.document_files.
CREATE OR REPLACE FUNCTION pm.attachments_to_documents() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM core.document_files d
     WHERE d.id = OLD.id AND d.app = 'projects' AND d.org_id = OLD.org_id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    UPDATE core.document_files d SET deleted_at = NEW.deleted_at, updated_at = now()
     WHERE d.id = NEW.id AND d.app = 'projects' AND d.org_id = NEW.org_id
       AND (d.deleted_at IS NULL) <> (NEW.deleted_at IS NULL);
    RETURN NULL;
  END IF;
  IF NEW.storage <> 'db' OR NEW.data IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, deleted_at, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, 'projects', 'attachment',
    CASE WHEN NEW.task_id IS NULL THEN 'project' ELSE 'task' END,
    coalesce(NEW.task_id, NEW.project_id)::text,
    coalesce(nullif(left(regexp_replace(NEW.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    pm.attachment_type(NEW.content_type), octet_length(NEW.data), encode(sha256(NEW.data), 'hex'),
    'db', NEW.data, NEW.uploaded_by, NEW.deleted_at, NEW.created_at, NEW.created_at
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS attachments_to_documents ON pm.attachments;
--> statement-breakpoint
CREATE TRIGGER attachments_to_documents AFTER INSERT OR DELETE OR UPDATE OF deleted_at ON pm.attachments
  FOR EACH ROW EXECUTE FUNCTION pm.attachments_to_documents();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  outside bigint;
  copied bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE a.storage <> 'db') INTO found, outside FROM pm.attachments a;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, deleted_at, created_at, updated_at)
  SELECT
    a.id, a.org_id, 'projects', 'attachment',
    CASE WHEN a.task_id IS NULL THEN 'project' ELSE 'task' END,
    coalesce(a.task_id, a.project_id)::text,
    coalesce(nullif(left(regexp_replace(a.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    pm.attachment_type(a.content_type), octet_length(a.data), encode(sha256(a.data), 'hex'),
    'db', a.data, a.uploaded_by, a.deleted_at, a.created_at, a.created_at
  FROM pm.attachments a
  WHERE a.storage = 'db' AND a.data IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'projects 0020: % files in pm.attachments, % copied to core.document_files, % kept outside the database and left.',
    found, copied, outside;
END $$;

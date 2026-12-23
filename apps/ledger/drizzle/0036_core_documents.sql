-- Ledger files move to the shared documents service (CORE-16, core 0067_documents): the photo or PDF
-- of a bill, expense receipts, files on invoices and estimates, and the invoice logo. Needs
-- core.document_files: run the core runner first (docs/DEPLOYMENT.md).
--   1. ledger_app may read and write only Ledger's files of the active organization.
--   2. The foreign key from ledger.settings.logo_attachment_id goes, because a new logo is no longer
--      a row in ledger.attachments. Ledger keeps the link in code: the logo is stored and settings
--      are pointed at it in the same transaction.
--   3. While the earlier release still runs, every file it writes to ledger.attachments is copied
--      forward, what it changes there (a waiting file gets its bill, "Send with the email" is ticked)
--      is changed here, and what it deletes there is deleted here, so nothing is lost and nothing a
--      person removed is kept between this migration and the deploy of the code that reads the core
--      table.
--   4. The files that exist are copied once, keeping their ids, so links to a file and
--      settings.logo_attachment_id keep pointing at the same file. Safe to run again.
-- In the core table a file's purpose is its old entity_type. The logo had no record; it now belongs
-- to the organization's settings (owner_type 'settings', owner_id the organization). "Send with the
-- email" is the label send, yes or no, on invoice and estimate files.
-- ledger.attachments is left in place and is not written by the new code. A later release drops the
-- table. It must drop the table (or the trigger first), never empty it row by row: a row deleted
-- there is deleted from core.document_files by the trigger below.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    RAISE NOTICE 'ledger 0036: role ledger_app is missing, nothing to grant.';
    RETURN;
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON core.document_files TO ledger_app;
  DROP POLICY IF EXISTS ledger_documents ON core.document_files;
  CREATE POLICY ledger_documents ON core.document_files FOR ALL TO ledger_app
    USING (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid)
    WITH CHECK (app = 'ledger' AND org_id = nullif(current_setting('ledger.org_id', true), '')::uuid);
END $$;
--> statement-breakpoint
ALTER TABLE ledger.settings DROP CONSTRAINT IF EXISTS settings_logo_attachment_id_fkey;
--> statement-breakpoint
-- Runs as the writer of ledger.attachments (no SECURITY DEFINER): ledger_app passes its own policy,
-- and nobody gains a way around it. A file kept outside the row (storage 'blob', which no release
-- ever wrote) has no bytes to copy and is left where it is. An update only changes a copy that is
-- still there: it never brings back a file the new code removed.
CREATE OR REPLACE FUNCTION ledger.attachments_copy_forward() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM core.document_files d
     WHERE d.id = OLD.id AND d.app = 'ledger' AND d.org_id = OLD.org_id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    UPDATE core.document_files d
       SET owner_type = CASE WHEN NEW.entity_id IS NOT NULL OR NEW.entity_type = 'settings' THEN NEW.entity_type END,
           owner_id = CASE WHEN NEW.entity_type = 'settings' THEN NEW.org_id::text ELSE NEW.entity_id::text END,
           links = CASE WHEN NEW.entity_type IN ('invoice', 'estimate')
                        THEN d.links || jsonb_build_object('send', CASE WHEN NEW.send_with_email THEN 'yes' ELSE 'no' END)
                        ELSE d.links END,
           updated_at = greatest(d.updated_at, NEW.updated_at)
     WHERE d.id = NEW.id AND d.app = 'ledger' AND d.org_id = NEW.org_id;
    RETURN NULL;
  END IF;
  IF NEW.storage <> 'db' OR NEW.data IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, links, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, created_at, updated_at)
  VALUES (
    NEW.id, NEW.org_id, 'ledger', NEW.entity_type,
    CASE WHEN NEW.entity_id IS NOT NULL OR NEW.entity_type = 'settings' THEN NEW.entity_type END,
    CASE WHEN NEW.entity_type = 'settings' THEN NEW.org_id::text ELSE NEW.entity_id::text END,
    CASE WHEN NEW.entity_type IN ('invoice', 'estimate')
         THEN jsonb_build_object('send', CASE WHEN NEW.send_with_email THEN 'yes' ELSE 'no' END) ELSE '{}'::jsonb END,
    coalesce(nullif(left(regexp_replace(NEW.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    NEW.content_type, octet_length(NEW.data), encode(sha256(NEW.data), 'hex'),
    'db', NEW.data, NEW.uploaded_by, NEW.created_at, NEW.updated_at
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION ledger.attachments_copy_forward() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_app') THEN
    GRANT EXECUTE ON FUNCTION ledger.attachments_copy_forward() TO ledger_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS attachments_copy_forward ON ledger.attachments;
--> statement-breakpoint
CREATE TRIGGER attachments_copy_forward AFTER INSERT OR UPDATE OR DELETE ON ledger.attachments
  FOR EACH ROW EXECUTE FUNCTION ledger.attachments_copy_forward();
--> statement-breakpoint
DO $$
DECLARE
  found bigint;
  outside bigint;
  copied bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE a.storage <> 'db' OR a.data IS NULL)
    INTO found, outside FROM ledger.attachments a;
  INSERT INTO core.document_files
    (id, org_id, app, purpose, owner_type, owner_id, links, name, content_type, size_bytes, sha256,
     storage, data, uploaded_by, created_at, updated_at)
  SELECT
    a.id, a.org_id, 'ledger', a.entity_type,
    CASE WHEN a.entity_id IS NOT NULL OR a.entity_type = 'settings' THEN a.entity_type END,
    CASE WHEN a.entity_type = 'settings' THEN a.org_id::text ELSE a.entity_id::text END,
    CASE WHEN a.entity_type IN ('invoice', 'estimate')
         THEN jsonb_build_object('send', CASE WHEN a.send_with_email THEN 'yes' ELSE 'no' END) ELSE '{}'::jsonb END,
    coalesce(nullif(left(regexp_replace(a.name, '[[:cntrl:]/\\]', '_', 'g'), 255), ''), 'file'),
    a.content_type, octet_length(a.data), encode(sha256(a.data), 'hex'),
    'db', a.data, a.uploaded_by, a.created_at, a.updated_at
  FROM ledger.attachments a
  WHERE a.storage = 'db' AND a.data IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'ledger 0036: % files in ledger.attachments, % copied to core.document_files, % already there, % kept outside the row and left.',
    found, copied, found - outside - copied, outside;
END $$;

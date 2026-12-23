-- core.document_files: the one store for files people attach to records (CORE-16, ME-12).
-- A row is one file of one app in one organization: what it is (`purpose`), the record it belongs to
-- (`owner_type`, `owner_id`, further record ids in `links`), what the bytes are (`content_type` as
-- detected from the bytes, `size_bytes`, `sha256`) and the bytes themselves.
-- Read and written only through @kitstak/documents (packages/platform/documents).
-- No grants here: each guarded app grants its own role its own rows in its own runner.
CREATE TABLE core.document_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('crm','wms','projects','pulse','crew','ledger')),
  purpose text NOT NULL CHECK (purpose ~ '^[a-z][a-z0-9_]{0,59}$'),
  -- The record the file belongs to. Both empty: uploaded and not attached yet, seen only by the uploader.
  owner_type text CHECK (owner_type ~ '^[a-z][a-z0-9_]{0,59}$'),
  owner_id text CHECK (char_length(owner_id) BETWEEN 1 AND 200 AND owner_id !~ '[[:cntrl:]]'),
  links jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(links) = 'object'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255 AND name !~ '[[:cntrl:]/\\]'),
  content_type text NOT NULL CHECK (content_type ~ '^[a-z0-9][a-z0-9.+-]{0,60}/[a-z0-9][a-z0-9.+-]{0,90}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- 'db': the bytes are in `data`. 'object': they are in an object store under `storage_key`.
  storage text NOT NULL CHECK (storage IN ('db','object')),
  storage_key text CHECK (char_length(storage_key) BETWEEN 1 AND 500),
  data bytea,
  uploaded_by uuid REFERENCES core."user"(id) ON DELETE SET NULL,
  expires_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_files_owner CHECK ((owner_type IS NULL) = (owner_id IS NULL)),
  CONSTRAINT document_files_where_stored CHECK (
    (storage = 'db' AND data IS NOT NULL AND storage_key IS NULL AND octet_length(data) = size_bytes)
    OR (storage = 'object' AND storage_key IS NOT NULL AND data IS NULL))
);
--> statement-breakpoint
CREATE INDEX document_files_owner ON core.document_files(org_id,app,owner_type,owner_id,created_at,id)
  WHERE owner_id IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX document_files_pending ON core.document_files(org_id,app,uploaded_by,created_at)
  WHERE owner_id IS NULL;
--> statement-breakpoint
CREATE INDEX document_files_expires ON core.document_files(app,expires_at) WHERE expires_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX document_files_deleted ON core.document_files(app,deleted_at) WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE core.document_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON core.document_files FROM PUBLIC;
--> statement-breakpoint
-- A lock under every app's own policy: whatever a later policy allows, a role under row level
-- security reaches only files of an organization its session is scoped to. Each app names its
-- organization in its own setting; an app's policy still has to name the app and that setting.
CREATE POLICY document_files_org ON core.document_files AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]))
  WITH CHECK (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]));

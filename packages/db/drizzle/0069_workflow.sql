-- The shared workflow engine (CORE-15): rule definitions and their run log.
--
-- core.workflow_definitions: one rule of one app in one organization. `kind` is the app's own
-- trigger name. A rule may belong to a record of the app (`scope_type`, `scope_id`: a board, a
-- project, a warehouse) or to the whole organization (both empty). `conditions` and `actions` are
-- lists the engine reads; `config` is for settings only the app's executors read.
-- core.workflow_runs: one row per time a rule met a record. `dedupe_key` makes "at most once per
-- record" a fact of the table, not of a select followed by an insert.
-- Read and written only through @kitstak/workflow (packages/platform/workflow).
-- No grants here: each guarded app grants its own role its own rows in its own runner.
CREATE TABLE core.workflow_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('crm','wms','projects','pulse','crew','ledger')),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,59}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  scope_type text CHECK (scope_type ~ '^[a-z][a-z0-9_]{0,59}$'),
  scope_id text CHECK (char_length(scope_id) BETWEEN 1 AND 200),
  match text NOT NULL DEFAULT 'All' CHECK (match IN ('All','Any')),
  conditions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(conditions) = 'array'),
  actions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(actions) = 'array'),
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  enabled boolean NOT NULL DEFAULT true,
  sequence integer NOT NULL DEFAULT 0,
  stop_processing boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- Records older than this never fire the rule (a rule does not reach back before it was made).
  since timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz,
  created_by uuid REFERENCES core."user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT workflow_definitions_scope CHECK ((scope_type IS NULL) = (scope_id IS NULL)),
  CONSTRAINT workflow_definitions_owner UNIQUE (org_id, app, id)
);
--> statement-breakpoint
CREATE INDEX workflow_definitions_live ON core.workflow_definitions (org_id, app, kind, sequence)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE core.workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('crm','wms','projects','pulse','crew','ledger')),
  definition_id uuid NOT NULL,
  subject_type text NOT NULL CHECK (subject_type ~ '^[a-z][a-z0-9_]{0,59}$'),
  subject_id text NOT NULL CHECK (char_length(subject_id) BETWEEN 1 AND 200),
  subject_title text CHECK (char_length(subject_title) <= 500),
  dedupe_key text CHECK (char_length(dedupe_key) BETWEEN 1 AND 300),
  -- claimed: a worker holds the record and has not finished. The rest are final.
  status text NOT NULL CHECK (status IN ('claimed','done','skipped','failed','no_match')),
  message text NOT NULL DEFAULT '' CHECK (char_length(message) <= 2000),
  result jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(result) = 'object'),
  depth integer NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 16),
  actor_id uuid REFERENCES core."user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  -- A run is always of a rule of the same organization and the same app, and goes when the rule or
  -- the organization goes.
  CONSTRAINT workflow_runs_definition FOREIGN KEY (org_id, app, definition_id)
    REFERENCES core.workflow_definitions (org_id, app, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX workflow_runs_once ON core.workflow_runs (definition_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX workflow_runs_recent ON core.workflow_runs (org_id, app, definition_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE core.workflow_definitions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.workflow_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON core.workflow_definitions, core.workflow_runs FROM PUBLIC;
--> statement-breakpoint
-- A lock under every app's own policy: whatever a later policy allows, a role under row level
-- security reaches only rules and runs of an organization its session is scoped to.
CREATE POLICY workflow_definitions_org ON core.workflow_definitions AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]))
  WITH CHECK (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]));
--> statement-breakpoint
CREATE POLICY workflow_runs_org ON core.workflow_runs AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]))
  WITH CHECK (org_id = ANY (ARRAY[
    nullif(current_setting('core.org_id', true), ''), nullif(current_setting('crew.org_id', true), ''),
    nullif(current_setting('crm.org_id', true), ''), nullif(current_setting('ledger.org_id', true), ''),
    nullif(current_setting('pm.org_id', true), ''), nullif(current_setting('pulse.org_id', true), '')]::uuid[]));

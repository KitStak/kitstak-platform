-- The catalog owns identity. Prices, payroll and document content stay in their source applications.
CREATE TABLE core.catalog_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('service','department','document')),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,63}$'),
  name text NOT NULL CHECK (name=btrim(name) AND length(name) BETWEEN 1 AND 160),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  archived boolean NOT NULL DEFAULT false,
  UNIQUE(org_id,kind,code),
  UNIQUE(org_id,id)
);
--> statement-breakpoint
CREATE TABLE core.catalog_history (
  org_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  version integer NOT NULL,
  actor_id uuid NOT NULL,
  name text NOT NULL,
  archived boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(org_id,entry_id,version),
  FOREIGN KEY(org_id,entry_id) REFERENCES core.catalog_entries(org_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE core.catalog_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.catalog_history ENABLE ROW LEVEL SECURITY;

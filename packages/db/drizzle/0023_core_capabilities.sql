-- T-09. A setting may narrow access but never grants a seat, plan or permission.
CREATE TABLE core.capability_settings (
  org_id uuid NOT NULL,
  capability text NOT NULL CHECK (capability ~ '^[a-z]+([.][a-z0-9_]+)+$'),
  enabled boolean NOT NULL,
  PRIMARY KEY (org_id, capability)
);
--> statement-breakpoint
CREATE TABLE core.organization_defaults (
  org_id uuid PRIMARY KEY,
  timezone text NOT NULL CHECK (btrim(timezone) <> ''),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
-- Some local installations bootstrap Better Auth after Core.
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL THEN
    ALTER TABLE core.capability_settings ADD FOREIGN KEY (org_id) REFERENCES core.organization(id) ON DELETE CASCADE;
    ALTER TABLE core.organization_defaults ADD FOREIGN KEY (org_id) REFERENCES core.organization(id) ON DELETE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE core.tax_thresholds (
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 1900 AND 9999),
  jurisdiction text NOT NULL CHECK (btrim(jurisdiction) <> ''),
  form_type text NOT NULL CHECK (btrim(form_type) <> ''),
  threshold_cents bigint NOT NULL CHECK (threshold_cents > 0),
  source text NOT NULL CHECK (btrim(source) <> ''),
  confirmed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tax_year, jurisdiction, form_type),
  CHECK (NOT confirmed OR source LIKE 'https://%')
);
--> statement-breakpoint
-- ADR-021 preserves the prior cutoff for the report's whole selectable year range.
-- These are explicitly unconfirmed carryovers, never a statement of tax law.
INSERT INTO core.tax_thresholds (tax_year,jurisdiction,form_type,threshold_cents,source)
SELECT y, 'US-federal', '1099-NEC', 60000, 'Legacy Ledger estimate pending accountant review (ADR-021)'
FROM generate_series(2000,2100) AS y;
--> statement-breakpoint
ALTER TABLE core.tax_thresholds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.capability_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.organization_defaults ENABLE ROW LEVEL SECURITY;

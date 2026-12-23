-- 2026-12-23. T-26, ADR-022: data retention is a configurable policy with a 90 day recovery period.
-- core.retention_policies holds the platform default (org_id NULL) and what a contract, a regulation
-- or a legal hold extends for one organization, for every app (module NULL) or one app. A row only
-- ever lengthens the recovery period: the reader takes the longest that applies. Staff write it with
-- the retention CLI of @kitstak/entitlements; no app writes it.
-- module carries no list of its own: core.entitlements owns the app list (0021, AF-14). The CLI
-- accepts only a known app, and a row naming an unknown app matches nothing.
--
-- Purge stays off. purge_enabled exists so the approved written policy (OA-14) has one place to turn
-- it on, in a later reviewed migration that also drops the CHECK below. Until then the database
-- refuses the value, and nothing in the code base deletes customer data on a retention end.
CREATE TABLE IF NOT EXISTS core.retention_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid,
  module text,
  recovery_days integer NOT NULL,
  basis text NOT NULL DEFAULT 'default',
  legal_hold boolean NOT NULL DEFAULT false,
  note text,
  purge_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retention_policies_days_check CHECK (recovery_days BETWEEN 1 AND 36500),
  CONSTRAINT retention_policies_basis_check
    CHECK (basis IN ('default', 'contract', 'regulation', 'legal_hold')),
  CONSTRAINT retention_policies_hold_basis CHECK (NOT legal_hold OR basis = 'legal_hold'),
  CONSTRAINT retention_policies_default_basis CHECK ((org_id IS NULL) = (basis = 'default')),
  CONSTRAINT retention_policies_purge_off CHECK (purge_enabled = false)
);
--> statement-breakpoint
-- One row per organization and app; NULL stands for "every organization" and "every app".
CREATE UNIQUE INDEX IF NOT EXISTS retention_policies_scope_unique
  ON core.retention_policies (
    coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(module, '')
  );
--> statement-breakpoint
ALTER TABLE core.retention_policies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Some local installations bootstrap Better Auth after Core.
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_constraint WHERE conname = 'retention_policies_org_id_fk'
      AND conrelid = 'core.retention_policies'::regclass
  ) THEN
    ALTER TABLE core.retention_policies
      ADD CONSTRAINT retention_policies_org_id_fk
      FOREIGN KEY (org_id) REFERENCES core.organization(id) ON DELETE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
-- The platform default of ADR-022: 90 days after an app is removed, a plan ends or a trial ends.
INSERT INTO core.retention_policies (org_id, module, recovery_days, basis, note)
VALUES (NULL, NULL, 90, 'default', 'ADR-022: default recovery period')
ON CONFLICT DO NOTHING;

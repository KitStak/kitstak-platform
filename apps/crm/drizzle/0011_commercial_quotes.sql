CREATE TABLE crm.commercial_quotes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 deal_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 title text NOT NULL,
 total_cents bigint NOT NULL CHECK(total_cents > 0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 estimate_id uuid,
 approved_by uuid NOT NULL,
 approved_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(org_id,deal_id),
 UNIQUE(org_id,estimate_id)
);
--> statement-breakpoint
ALTER TABLE crm.commercial_quotes ENABLE ROW LEVEL SECURITY;

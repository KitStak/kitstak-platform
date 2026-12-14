CREATE TABLE core.order_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 source text NOT NULL CHECK(source IN ('deal','build')),
 source_id uuid NOT NULL,
 container_id uuid,
 customer_id uuid NOT NULL,
 requested_by uuid NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
 target_id uuid,
 completed_at timestamptz,
 UNIQUE(org_id,source,source_id),
 CHECK((target_id IS NULL)=(completed_at IS NULL))
);
--> statement-breakpoint
ALTER TABLE core.order_requests ENABLE ROW LEVEL SECURITY;

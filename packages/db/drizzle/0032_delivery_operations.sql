ALTER TABLE core.event_outbox ADD COLUMN sequence_no bigint GENERATED ALWAYS AS IDENTITY;
--> statement-breakpoint
CREATE INDEX event_order ON core.event_outbox(org_id,source,entity_id,sequence_no);
--> statement-breakpoint
CREATE TABLE core.event_recoveries(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 event_id uuid NOT NULL, actor_id uuid NOT NULL, attempts integer NOT NULL, reason text,
 recovered_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE core.event_recoveries ENABLE ROW LEVEL SECURITY;

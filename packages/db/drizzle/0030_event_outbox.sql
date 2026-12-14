CREATE TABLE core.event_outbox (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind ~ '^[a-z_]+[.][a-z_]+[.]v[1-9][0-9]*$'),
  source text NOT NULL,
  entity_id text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,id)
);
--> statement-breakpoint
CREATE TABLE core.event_deliveries (
  org_id uuid NOT NULL,
  event_id uuid NOT NULL,
  consumer text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  parked_at timestamptz,
  reason text,
  PRIMARY KEY (event_id,consumer),
  FOREIGN KEY (org_id,event_id) REFERENCES core.event_outbox(org_id,id) ON DELETE CASCADE,
  CHECK (processed_at IS NULL OR parked_at IS NULL)
);
--> statement-breakpoint
CREATE INDEX event_deliveries_ready ON core.event_deliveries(org_id,consumer,available_at)
 WHERE processed_at IS NULL AND parked_at IS NULL;
--> statement-breakpoint
ALTER TABLE core.event_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE core.event_deliveries ENABLE ROW LEVEL SECURITY;

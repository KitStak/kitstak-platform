-- Events are dated observations. Keep only the latest per source entity.
-- No payment amounts or personal timesheet data are stored here.
CREATE TABLE pm.workflow_updates (
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('work_order.released.v1','inventory.received.v1','time_entry.approved.v1','invoice.paid.v1')),
  entity_id text NOT NULL,
  event_id uuid NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL,
  summary jsonb NOT NULL,
  PRIMARY KEY (org_id,kind,entity_id)
);
--> statement-breakpoint
ALTER TABLE pm.workflow_updates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX workflow_updates_recent ON pm.workflow_updates (org_id,kind,occurred_at DESC);

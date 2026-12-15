-- References only. Views still enforce board and source permissions and
-- re-read the current native record before showing any invoice or shipment.
CREATE TABLE crm.workflow_activity (
 org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('invoice.paid.v1','shipment.confirmed.v1')),
 entity_id text NOT NULL,
 customer_id uuid NOT NULL,
 version bigint NOT NULL CHECK(version >= 0),
 event_id uuid NOT NULL,
 occurred_at timestamptz NOT NULL,
 PRIMARY KEY (org_id,kind,entity_id), UNIQUE(org_id,event_id)
);
--> statement-breakpoint
ALTER TABLE crm.workflow_activity ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX workflow_activity_account ON crm.workflow_activity(org_id,customer_id,kind,occurred_at DESC);

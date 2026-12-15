-- A historical review cue. No personal time rows, rates, or amounts are copied.
CREATE TABLE ledger.workflow_reviews (
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('production.completed.v1','inventory.received.v1',
                                     'time_entry.approved.v1','shipment.confirmed.v1')),
  reference text NOT NULL,
  summary text NOT NULL,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (org_id,event_id)
);
--> statement-breakpoint
CREATE INDEX workflow_reviews_latest ON ledger.workflow_reviews(org_id,kind,occurred_at DESC);
--> statement-breakpoint
ALTER TABLE ledger.workflow_reviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 CREATE POLICY ledger_workflow_sources ON core.event_outbox FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND (source,kind) IN
 (('wms','shipment.confirmed.v1'),('wms','inventory.received.v1'),
  ('crew','time_entry.approved.v1'),('projects','production.completed.v1')));
 GRANT SELECT, INSERT ON ledger.workflow_reviews TO ledger_app;
 GRANT DELETE ON ledger.workflow_reviews TO ledger_app;
 CREATE POLICY ledger_workflow_purge ON ledger.workflow_reviews FOR DELETE TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND current_setting('ledger.allow_purge',true)='on');
 CREATE POLICY ledger_org_isolation ON ledger.workflow_reviews FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid);
 CREATE POLICY ledger_workflow_review_insert ON ledger.workflow_reviews FOR INSERT TO ledger_app
 WITH CHECK (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
  AND EXISTS (SELECT FROM core.event_outbox e JOIN core.event_deliveries d
    ON (d.org_id,d.event_id)=(e.org_id,e.id) WHERE e.org_id=workflow_reviews.org_id
    AND e.id=workflow_reviews.event_id AND e.kind=workflow_reviews.kind
    AND d.consumer='ledger' AND d.processed_at IS NULL AND d.parked_at IS NULL));
END $$;

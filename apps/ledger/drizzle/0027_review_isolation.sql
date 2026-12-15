-- Keep tenant isolation common to every operation. Command-specific checks
-- must be restrictive so the broad workspace policy cannot authorize an
-- unbacked review or a deletion outside the purge transaction.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 DROP POLICY ledger_org_isolation ON ledger.workflow_reviews;
 DROP POLICY ledger_workflow_purge ON ledger.workflow_reviews;
 DROP POLICY ledger_workflow_review_insert ON ledger.workflow_reviews;
 CREATE POLICY ledger_org_isolation ON ledger.workflow_reviews FOR ALL TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid)
 WITH CHECK (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid);
 CREATE POLICY ledger_workflow_purge ON ledger.workflow_reviews AS RESTRICTIVE FOR DELETE TO ledger_app
 USING (current_setting('ledger.allow_purge',true)='on');
 CREATE POLICY ledger_workflow_immutable ON ledger.workflow_reviews AS RESTRICTIVE FOR UPDATE TO ledger_app
 USING (false) WITH CHECK (false);
 CREATE POLICY ledger_workflow_review_insert ON ledger.workflow_reviews AS RESTRICTIVE FOR INSERT TO ledger_app
 WITH CHECK (EXISTS (SELECT FROM core.event_outbox e JOIN core.event_deliveries d
    ON (d.org_id,d.event_id)=(e.org_id,e.id) WHERE e.org_id=workflow_reviews.org_id
    AND e.id=workflow_reviews.event_id AND e.kind=workflow_reviews.kind
    AND d.consumer='ledger' AND d.processed_at IS NULL AND d.parked_at IS NULL));
END $$;

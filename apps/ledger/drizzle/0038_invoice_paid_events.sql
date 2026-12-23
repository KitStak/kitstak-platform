-- Ledger publishes invoice.paid.v1 (EVT-06) in the transaction that applies a payment to an invoice.
-- ledger_app may add only that kind for the workspace of ledger.org_id, read it back, and address a
-- delivery of its own event to Pulse. 0028 already gave the column grants and the Pulse check, and
-- its policies for the document signal stay as they are. Safe to run again.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 DROP POLICY IF EXISTS ledger_workflow_read ON core.event_outbox;
 CREATE POLICY ledger_workflow_read ON core.event_outbox FOR SELECT TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
 AND source='ledger' AND kind='invoice.paid.v1');
 DROP POLICY IF EXISTS ledger_workflow_add ON core.event_outbox;
 CREATE POLICY ledger_workflow_add ON core.event_outbox FOR INSERT TO ledger_app
 WITH CHECK(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
 AND source='ledger' AND kind='invoice.paid.v1');
 DROP POLICY IF EXISTS ledger_workflow_delivery ON core.event_deliveries;
 CREATE POLICY ledger_workflow_delivery ON core.event_deliveries FOR INSERT TO ledger_app
 WITH CHECK(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='pulse'
 AND EXISTS(SELECT FROM core.event_outbox e WHERE e.id=event_id
 AND e.org_id=event_deliveries.org_id AND e.source='ledger' AND e.kind='invoice.paid.v1'));
END $$;

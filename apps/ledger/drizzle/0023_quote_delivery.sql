DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 CREATE POLICY ledger_quote_approvals ON core.event_outbox FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
 AND source='crm' AND kind='quote.approved.v1');
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX one_quote_approval_per_estimate ON ledger.activity(org_id,entity_id) WHERE verb='estimate.quote_approved' AND entity_type='estimate';
--> statement-breakpoint
CREATE INDEX quote_delivery_by_estimate ON core.event_outbox(org_id,(body#>>'{payload,ledgerEstimateId}')) WHERE source='crm' AND kind='quote.approved.v1';

-- Ledger may publish settled invoices but cannot mark consumer work complete.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 GRANT INSERT (id,org_id,source,kind,entity_id,body) ON core.event_outbox TO ledger_app;
 GRANT INSERT (org_id,event_id,consumer) ON core.event_deliveries TO ledger_app;
 -- 0021 uses FOR ALL for the Ledger consumer. The new INSERT privilege
 -- must never turn that consumer policy into a self-publication route.
 CREATE POLICY ledger_no_self_delivery ON core.event_deliveries AS RESTRICTIVE FOR INSERT TO ledger_app
 WITH CHECK (consumer <> 'ledger');
 CREATE POLICY ledger_paid_read ON core.event_outbox FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
   AND source='ledger' AND kind='invoice.paid.v1');
 CREATE POLICY ledger_paid_publish ON core.event_outbox FOR INSERT TO ledger_app
 WITH CHECK (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
   AND source='ledger' AND kind='invoice.paid.v1'
   AND (body->>'tenantId')=org_id::text AND (body->>'eventId')=id::text
   AND (body->>'source')=source AND (body->>'type')=kind AND (body->>'entityId')=entity_id);
 CREATE POLICY ledger_receipt_read ON core.event_deliveries FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
   AND consumer IN ('projects','crm','pulse') AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id
    AND e.id=event_deliveries.event_id AND e.source='ledger' AND e.kind='invoice.paid.v1'));
 CREATE POLICY ledger_receipt_publish ON core.event_deliveries FOR INSERT TO ledger_app
 WITH CHECK (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
   AND consumer IN ('projects','crm','pulse') AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id
    AND e.id=event_deliveries.event_id AND e.source='ledger' AND e.kind='invoice.paid.v1'));
END $$;

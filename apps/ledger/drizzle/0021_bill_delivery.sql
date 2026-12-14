-- Consumer only. The WMS transaction publishes using its existing host connection.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 GRANT SELECT ON core.event_outbox,core.event_deliveries TO ledger_app;
 GRANT UPDATE (attempts,available_at,processed_at,parked_at,reason) ON core.event_deliveries TO ledger_app;
 CREATE POLICY ledger_bill_events ON core.event_outbox FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
        AND source='wms' AND kind='warehouse_bill.sent.v1');
 CREATE POLICY ledger_delivery ON core.event_deliveries FOR ALL TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='ledger')
 WITH CHECK (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='ledger');
END $$;

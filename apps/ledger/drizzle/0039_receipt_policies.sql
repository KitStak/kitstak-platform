-- F-218: what ledger_app may do with delivery receipts, one policy per action.
-- 0021 gave it one FOR ALL policy on receipts addressed to Ledger. With the INSERT grant of 0028 that
-- policy also let it add a receipt addressed to Ledger for any event of its own workspace. Ledger never
-- does: the WMS, the CRM and core.capture_feed() address events to Ledger, and Ledger reads the receipt
-- and settles it. So receipts addressed to Ledger become read and update only. Ledger inserts
-- only its own events addressed to Pulse, and those keep their narrow policies: ledger_pulse_delivery
-- (0028) and ledger_workflow_delivery (0038).
-- Safe to run again.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 DROP POLICY IF EXISTS ledger_delivery ON core.event_deliveries;
 DROP POLICY IF EXISTS ledger_receipts_read ON core.event_deliveries;
 CREATE POLICY ledger_receipts_read ON core.event_deliveries FOR SELECT TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='ledger');
 DROP POLICY IF EXISTS ledger_receipts_update ON core.event_deliveries;
 CREATE POLICY ledger_receipts_update ON core.event_deliveries FOR UPDATE TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='ledger')
 WITH CHECK(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='ledger');
END $$;

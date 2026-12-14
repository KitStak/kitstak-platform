DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 CREATE POLICY ledger_bill_changes ON core.event_outbox FOR SELECT TO ledger_app
 USING (org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND source='wms'
 AND kind IN ('warehouse_bill.approved.v1','warehouse_bill.moved_to_draft.v1','warehouse_bill.recalculated.v1','warehouse_bill.renumbered.v1','warehouse_bill.canceled.v1','warehouse_bill.deleted.v1','warehouse_bill.exported.v1'));
END $$;

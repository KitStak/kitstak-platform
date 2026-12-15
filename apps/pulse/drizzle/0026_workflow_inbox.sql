-- Pulse can claim only its own receipts and read only the six source notifications it handles.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 GRANT SELECT (id,org_id,kind,source,entity_id,body,created_at,sequence_no) ON core.event_outbox TO pulse_app;
 GRANT SELECT (org_id,event_id,consumer,attempts,reason,available_at,processed_at,parked_at),
   UPDATE (attempts,reason,available_at,processed_at,parked_at) ON core.event_deliveries TO pulse_app;
 CREATE POLICY pulse_workflow_read ON core.event_outbox FOR SELECT TO pulse_app
 USING (org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND (source,kind) IN (
   ('wms','work_order.released.v1'),('wms','inventory.received.v1'),('wms','shipment.confirmed.v1'),
   ('projects','production.completed.v1'),('crew','time_entry.approved.v1'),('ledger','invoice.paid.v1')
 ));
 CREATE POLICY pulse_workflow_claim ON core.event_deliveries FOR SELECT TO pulse_app
 USING (org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND consumer='pulse' AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id AND e.id=event_deliveries.event_id));
 CREATE POLICY pulse_workflow_finish ON core.event_deliveries FOR UPDATE TO pulse_app
 USING (org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND consumer='pulse' AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id AND e.id=event_deliveries.event_id))
 WITH CHECK (org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND consumer='pulse');
END $$;

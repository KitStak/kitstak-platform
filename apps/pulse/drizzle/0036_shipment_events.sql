-- Pulse consumes shipment.confirmed.v1 (EVT-06). Read only: the delivery policy of 0032 already
-- limits pulse_app to its own receipts in the workspace of pulse.org_id.
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 DROP POLICY IF EXISTS pulse_workflow_read ON core.event_outbox;
 CREATE POLICY pulse_workflow_read ON core.event_outbox FOR SELECT TO pulse_app
 USING(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid
 AND (source,kind) IN (('wms','shipment.confirmed.v1')));
END $$;

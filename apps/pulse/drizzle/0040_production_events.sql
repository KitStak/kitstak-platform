-- Pulse also consumes production.completed.v1 from Projects (EVT-06). Read only, as in 0036.
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 DROP POLICY IF EXISTS pulse_workflow_read ON core.event_outbox;
 CREATE POLICY pulse_workflow_read ON core.event_outbox FOR SELECT TO pulse_app
 USING(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid
 AND (source,kind) IN (('wms','work_order.released.v1'),('wms','shipment.confirmed.v1'),('crew','time_entry.approved.v1'),('projects','production.completed.v1')));
END $$;

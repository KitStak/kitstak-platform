DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='pulse_app') THEN RETURN; END IF;
 GRANT SELECT ON core.event_outbox,core.event_deliveries TO pulse_app;
 GRANT UPDATE(attempts,available_at,processed_at,parked_at,reason) ON core.event_deliveries TO pulse_app;
 CREATE POLICY pulse_signals ON core.event_outbox FOR SELECT TO pulse_app
 USING (org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND
 (source,kind) IN (('ledger','ledger_document.changed.v1'),('wms','work_order.changed.v1'),
 ('crm','deal.stage_changed.v1'),('projects','project.time_logged.v1'),('projects','program.changed.v1')));
 CREATE POLICY pulse_deliveries ON core.event_deliveries FOR ALL TO pulse_app
 USING(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND consumer='pulse')
 WITH CHECK(org_id=nullif(current_setting('pulse.org_id',true),'')::uuid AND consumer='pulse');
END $$;

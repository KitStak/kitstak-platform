DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='ledger_app') THEN RETURN; END IF;
 GRANT INSERT(id,org_id,source,kind,entity_id,body) ON core.event_outbox TO ledger_app;
 GRANT INSERT(org_id,event_id,consumer) ON core.event_deliveries TO ledger_app;
 GRANT SELECT(org_id,module,revoked_at) ON core.entitlements TO ledger_app;
 CREATE POLICY ledger_pulse_subscription ON core.entitlements FOR SELECT TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND module='pulse');
 CREATE POLICY ledger_signals_read ON core.event_outbox FOR SELECT TO ledger_app
 USING(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
 AND source='ledger' AND kind='ledger_document.changed.v1');
 CREATE POLICY ledger_signals_add ON core.event_outbox FOR INSERT TO ledger_app
 WITH CHECK(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid
 AND source='ledger' AND kind='ledger_document.changed.v1');
 CREATE POLICY ledger_pulse_delivery ON core.event_deliveries FOR INSERT TO ledger_app
 WITH CHECK(org_id=nullif(current_setting('ledger.org_id',true),'')::uuid AND consumer='pulse'
 AND EXISTS(SELECT FROM core.event_outbox e WHERE e.id=event_id
 AND e.org_id=event_deliveries.org_id AND e.source='ledger' AND e.kind='ledger_document.changed.v1'));
END $$;

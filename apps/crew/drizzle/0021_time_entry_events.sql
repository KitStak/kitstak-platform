-- Crew publishes time_entry.approved.v1 (EVT-06) in the transaction that approves a week.
-- crew_app may add only that kind for the workspace of crew.org_id, read it back, see whether the
-- workspace has Pulse, and address a delivery of its own event to Pulse. Nothing else changes.
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='crew_app') THEN RETURN; END IF;
 GRANT INSERT(id,org_id,source,kind,entity_id,body) ON core.event_outbox TO crew_app;
 GRANT INSERT(org_id,event_id,consumer) ON core.event_deliveries TO crew_app;
 GRANT SELECT(org_id,module,revoked_at) ON core.entitlements TO crew_app;
 DROP POLICY IF EXISTS crew_workflow_subscription ON core.entitlements;
 CREATE POLICY crew_workflow_subscription ON core.entitlements FOR SELECT TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND module='pulse');
 DROP POLICY IF EXISTS crew_workflow_read ON core.event_outbox;
 CREATE POLICY crew_workflow_read ON core.event_outbox FOR SELECT TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid
 AND source='crew' AND kind='time_entry.approved.v1');
 DROP POLICY IF EXISTS crew_workflow_add ON core.event_outbox;
 CREATE POLICY crew_workflow_add ON core.event_outbox FOR INSERT TO crew_app
 WITH CHECK(org_id=nullif(current_setting('crew.org_id',true),'')::uuid
 AND source='crew' AND kind='time_entry.approved.v1');
 -- 0019 gave crew_app one FOR ALL policy on its own receipts. With the INSERT grant above that
 -- policy would also let it add a delivery addressed to Crew, so it becomes read and update only.
 DROP POLICY IF EXISTS crew_receipts ON core.event_deliveries;
 DROP POLICY IF EXISTS crew_receipts_read ON core.event_deliveries;
 CREATE POLICY crew_receipts_read ON core.event_deliveries FOR SELECT TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew');
 DROP POLICY IF EXISTS crew_receipts_update ON core.event_deliveries;
 CREATE POLICY crew_receipts_update ON core.event_deliveries FOR UPDATE TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew')
 WITH CHECK(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew');
 DROP POLICY IF EXISTS crew_workflow_delivery ON core.event_deliveries;
 CREATE POLICY crew_workflow_delivery ON core.event_deliveries FOR INSERT TO crew_app
 WITH CHECK(org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='pulse'
 AND EXISTS(SELECT FROM core.event_outbox e WHERE e.id=event_id
 AND e.org_id=event_deliveries.org_id AND e.source='crew' AND e.kind='time_entry.approved.v1'));
END $$;

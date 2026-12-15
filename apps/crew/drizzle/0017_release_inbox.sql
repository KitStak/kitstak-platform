-- The existing publication policies cover only Crew time. A notification can
-- invalidate the WMS plan input for this organization, never another inbox.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='crew_app') THEN RETURN; END IF;
 GRANT SELECT (created_at,sequence_no) ON core.event_outbox TO crew_app;
 GRANT SELECT (attempts,reason,available_at,processed_at,parked_at),
   UPDATE (attempts,reason,available_at,processed_at,parked_at) ON core.event_deliveries TO crew_app;
 CREATE POLICY crew_release_read ON core.event_outbox FOR SELECT TO crew_app
 USING (org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND source='wms' AND kind='work_order.released.v1');
 CREATE POLICY crew_release_claim ON core.event_deliveries FOR SELECT TO crew_app
 USING (org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew' AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id AND e.id=event_deliveries.event_id AND e.source='wms' AND e.kind='work_order.released.v1'));
 CREATE POLICY crew_release_finish ON core.event_deliveries FOR UPDATE TO crew_app
 USING (org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew' AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id AND e.id=event_deliveries.event_id AND e.source='wms' AND e.kind='work_order.released.v1'))
 WITH CHECK (org_id=nullif(current_setting('crew.org_id',true),'')::uuid AND consumer='crew');
END $$;

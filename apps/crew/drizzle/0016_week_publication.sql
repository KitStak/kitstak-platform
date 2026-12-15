-- Only Crew-origin approved time. The producer cannot acknowledge deliveries.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='crew_app') THEN RETURN; END IF;
 GRANT SELECT (id,org_id,source,kind,entity_id,body), INSERT (id,org_id,source,kind,entity_id,body) ON core.event_outbox TO crew_app;
 GRANT SELECT (org_id,event_id,consumer), INSERT (org_id,event_id,consumer) ON core.event_deliveries TO crew_app;
 CREATE POLICY crew_time_read ON core.event_outbox FOR SELECT TO crew_app
 USING (org_id=nullif(current_setting('crew.org_id',true),'')::uuid
   AND source='crew' AND kind='time_entry.approved.v1');
 CREATE POLICY crew_time_publish ON core.event_outbox FOR INSERT TO crew_app
 WITH CHECK (org_id=nullif(current_setting('crew.org_id',true),'')::uuid
   AND source='crew' AND kind='time_entry.approved.v1'
   AND (body->>'tenantId')=org_id::text AND (body->>'eventId')=id::text
   AND (body->>'source')=source AND (body->>'type')=kind AND (body->>'entityId')=entity_id);
 CREATE POLICY crew_receipt_read ON core.event_deliveries FOR SELECT TO crew_app
 USING (org_id=nullif(current_setting('crew.org_id',true),'')::uuid
   AND consumer IN ('projects','ledger','pulse') AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id
    AND e.id=event_deliveries.event_id AND e.source='crew' AND e.kind='time_entry.approved.v1'));
 CREATE POLICY crew_receipt_publish ON core.event_deliveries FOR INSERT TO crew_app
 WITH CHECK (org_id=nullif(current_setting('crew.org_id',true),'')::uuid
   AND consumer IN ('projects','ledger','pulse') AND EXISTS
   (SELECT FROM core.event_outbox e WHERE e.org_id=event_deliveries.org_id
    AND e.id=event_deliveries.event_id AND e.source='crew' AND e.kind='time_entry.approved.v1'));
END $$;

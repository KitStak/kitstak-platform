-- Crew consumes work_order.released.v1 from the warehouse (EVT-06). Read only: the receipt policies of 0021
-- already limit crew_app to its own receipts in the workspace of crew.org_id.
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='crew_app') THEN RETURN; END IF;
 DROP POLICY IF EXISTS crew_workflow_inbox ON core.event_outbox;
 CREATE POLICY crew_workflow_inbox ON core.event_outbox FOR SELECT TO crew_app
 USING(org_id=nullif(current_setting('crew.org_id',true),'')::uuid
 AND (source,kind) IN (('wms','work_order.released.v1')));
END $$;

-- The Projects worker enumerates pending organization IDs, never event bodies.
CREATE OR REPLACE FUNCTION core.pending_signal_orgs(receiver text,cursor_id uuid,batch_size integer)
RETURNS TABLE(org_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT DISTINCT d.org_id FROM core.event_deliveries d JOIN core.event_outbox e
    ON (d.org_id,d.event_id)=(e.org_id,e.id)
    WHERE session_user='kitstak_projects' AND receiver='projects' AND d.consumer=receiver
      AND ((e.source='crm' AND e.kind IN ('crm_record.status_changed.v1','deal.won_wake.v1'))
        OR (e.source='wms' AND e.kind='warehouse_record.status_changed.v1')
        OR (e.source='projects' AND e.kind='task.created.v1'))
      AND d.processed_at IS NULL AND d.parked_at IS NULL AND d.available_at<=now()
      AND (cursor_id IS NULL OR d.org_id>cursor_id)
    ORDER BY d.org_id LIMIT greatest(0,least(batch_size,500))
$$;
REVOKE ALL ON FUNCTION core.pending_signal_orgs(text,uuid,integer) FROM PUBLIC;
DO $roles$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='kitstak_auth') THEN
    GRANT EXECUTE ON FUNCTION core.pending_signal_orgs(text,uuid,integer) TO kitstak_auth;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='kitstak_projects') THEN
    GRANT EXECUTE ON FUNCTION core.pending_signal_orgs(text,uuid,integer) TO kitstak_projects;
  END IF;
END
$roles$;

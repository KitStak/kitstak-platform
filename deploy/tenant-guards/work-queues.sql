-- Scheduler discovery only. All subsequent reads and writes use the selected tenant's RLS policies.
CREATE OR REPLACE FUNCTION core.workspaces_due(job text)
RETURNS TABLE(org_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT n.org_id FROM crm.notifications n WHERE session_user='kitstak_crm'
    AND job='mail' AND n.email_handled_at IS NULL
  UNION SELECT a.org_id FROM crm.automations a WHERE session_user='kitstak_crm'
    AND job='past_due' AND a.enabled AND a.deleted_at IS NULL AND a.trigger->>'type'='account_past_due'
  UNION SELECT d.org_id FROM core.event_deliveries d JOIN core.event_outbox e
    ON (d.org_id,d.event_id)=(e.org_id,e.id)
    WHERE session_user='kitstak_crm' AND job='past_due' AND d.consumer='crm'
      AND e.source='ledger' AND e.kind='ledger_feed.invalidated.v1'
      AND e.body#>>'{payload,table}' IN ('invoices','payments','payment_applications')
      AND d.processed_at IS NULL AND d.parked_at IS NULL AND d.available_at<=now()
  UNION SELECT n.org_id FROM pm.notifications n WHERE session_user='kitstak_projects'
    AND job='mail' AND n.email_handled_at IS NULL
  UNION SELECT a.org_id FROM pm.automations a WHERE session_user='kitstak_projects'
    AND job='rules' AND a.enabled AND a.deleted_at IS NULL
  UNION SELECT t.org_id FROM pm.record_triggers t WHERE session_user='kitstak_projects'
    AND job='rules' AND t.enabled AND t.deleted_at IS NULL
  UNION SELECT p.org_id FROM pm.projects p WHERE session_user='kitstak_projects'
    AND job='programs' AND p.kind='program' AND p.deleted_at IS NULL
  UNION SELECT e.org_id FROM pm.integration_events e WHERE session_user='kitstak_projects'
    AND job='events' AND e.processed_at IS NULL AND (e.claimed_until IS NULL OR e.claimed_until<now())
  UNION SELECT d.org_id FROM core.event_deliveries d WHERE session_user='kitstak_projects'
    AND job='events' AND d.consumer='projects' AND d.processed_at IS NULL AND d.parked_at IS NULL AND d.available_at<=now()
$$;
REVOKE ALL ON FUNCTION core.workspaces_due(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.workspaces_due(text) TO kitstak_auth;

-- Resolve only the workspace. A scoped second read checks revocation, expiry and link type.
CREATE OR REPLACE FUNCTION core.link_workspace(kind text, digest text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN session_user='kitstak_crew' AND kind='agency' THEN
      (SELECT org_id FROM crew.agency_links WHERE token_hash=digest LIMIT 1)
    WHEN session_user='kitstak_crew' AND kind='kiosk' THEN
      (SELECT org_id FROM crew.kiosk_devices WHERE token_hash=digest LIMIT 1)
    WHEN session_user='kitstak_pulse' AND kind='device' THEN
      (SELECT org_id FROM pulse.device_links WHERE token_hash=digest LIMIT 1)
    WHEN session_user='kitstak_ledger' AND kind='invoice' THEN
      (SELECT org_id FROM ledger.public_links WHERE token_hash=digest LIMIT 1)
    WHEN session_user='kitstak_ledger' AND kind='estimate' THEN
      (SELECT org_id FROM ledger.estimate_links WHERE token_hash=digest LIMIT 1)
  END
$$;
REVOKE ALL ON FUNCTION core.link_workspace(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.link_workspace(text,text) TO kitstak_auth;

-- Scheduling only needs identifiers. Never return operational data without a tenant.
CREATE OR REPLACE FUNCTION core.scheduled_workspaces() RETURNS TABLE(org_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT DISTINCT s.org_id FROM crew.sites s WHERE session_user='kitstak_crew'
  UNION ALL
  SELECT p.org_id FROM pulse.settings p WHERE session_user='kitstak_pulse'
  UNION ALL
  SELECT l.org_id FROM ledger.settings l WHERE session_user='kitstak_ledger'
$$;
REVOKE ALL ON FUNCTION core.scheduled_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.scheduled_workspaces() TO kitstak_auth;

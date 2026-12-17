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

-- No organization yet. A pending card is visible only to its verified recipient
-- with a live, unblocked session. Acceptance remains a separate Portal operation.
CREATE OR REPLACE FUNCTION core.pending_invitations(session_token text)
RETURNS TABLE(id uuid, org_name text, inviter_name text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT i.id,o.name,inviter.name
  FROM core.session s JOIN core."user" recipient ON recipient.id=s.user_id
  JOIN core.invitation i ON lower(i.email)=lower(recipient.email)
  JOIN core.organization o ON o.id=i.organization_id
  LEFT JOIN core."user" inviter ON inviter.id=i.inviter_id
  WHERE session_user IN ('kitstak_crew','kitstak_ledger','kitstak_pulse')
    AND s.user_id=nullif(current_setting('core.actor_id',true),'')::uuid
    AND s.token=$1 AND $1<>'' AND s.expires_at>now() AND recipient.email_verified
    AND NOT EXISTS (SELECT FROM core.sign_in_blocks b WHERE b.user_id=s.user_id)
    AND i.status='pending' AND i.expires_at>now()
  ORDER BY i.expires_at DESC,i.id LIMIT 5
$$;
REVOKE ALL ON FUNCTION core.pending_invitations(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.pending_invitations(text) TO kitstak_auth;

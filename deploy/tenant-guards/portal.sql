-- Minimal cross-organization dispatch metadata. The worker switches to the returned
-- organization for all processing, including the run log and retention.
CREATE OR REPLACE FUNCTION core.identity_workspaces() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT o.id FROM core.organization o
  LEFT JOIN core.identity_sync_runs r ON r.org_id=o.id
  ORDER BY r.attempted_at NULLS FIRST,o.id LIMIT 100
$$;
REVOKE ALL ON FUNCTION core.identity_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.identity_workspaces() TO kitstak_portal;
-- These invoker functions still run under the caller's RLS for this iteration.
GRANT EXECUTE ON FUNCTION core.reconcile_identities(uuid), core.complete_extension_links(uuid),
  core.link_graph(uuid) TO kitstak_portal;
GRANT UPDATE(core_item_id,version,updated_at) ON pulse.items TO kitstak_portal;
-- Pruning must have a complete graph snapshot (the owner function sets row_security=off
-- so filtered reads can never be mistaken for deletions). Keep that boundary narrow.
CREATE OR REPLACE FUNCTION core.prune_workspace_links(tenant uuid) RETURNS integer
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF tenant IS DISTINCT FROM nullif(current_setting('core.org_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Identity worker workspace mismatch' USING ERRCODE='42501';
  END IF;
  RETURN core.prune_dead_links(tenant);
END;
$$;
REVOKE ALL ON FUNCTION core.prune_workspace_links(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.prune_workspace_links(uuid) TO kitstak_portal;

-- Before workspace selection only a verified user's own onboarding state is available.
GRANT SELECT(id,email,status) ON core.invitation TO kitstak_auth;
DROP POLICY IF EXISTS accepted_own ON core.invitation;
CREATE POLICY accepted_own ON core.invitation FOR SELECT TO kitstak_auth USING (
 status='accepted' AND EXISTS (SELECT FROM core."user" u
    WHERE u.id=nullif(current_setting('core.actor_id',true),'')::uuid
      AND lower(u.email)=lower(invitation.email)));
GRANT SELECT, INSERT, UPDATE ON core.signup_intents TO kitstak_auth;
DROP POLICY IF EXISTS signup_own ON core.signup_intents;
CREATE POLICY signup_own ON core.signup_intents TO kitstak_auth USING (
 user_id=nullif(current_setting('core.actor_id',true),'')::uuid
 AND (org_id IS NULL OR org_id IN (SELECT id FROM core.organization)));

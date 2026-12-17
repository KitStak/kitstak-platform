-- Minimal cross-organization dispatch metadata. The worker switches to the returned
-- organization for all processing, including the run log and retention.
CREATE OR REPLACE FUNCTION core.identity_workspaces() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT o.id FROM core.organization o
  LEFT JOIN core.identity_sync_runs r ON r.org_id=o.id
  WHERE session_user='kitstak_portal'
  ORDER BY r.attempted_at NULLS FIRST,o.id LIMIT 100
$$;
REVOKE ALL ON FUNCTION core.identity_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.identity_workspaces() TO kitstak_auth;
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

-- Mail delivery may access only the current, unguessable per-send key and no workspace mail.
GRANT SELECT, INSERT, UPDATE ON core.billing_emails TO kitstak_auth;
DROP POLICY IF EXISTS portal_code ON core.billing_emails;
CREATE POLICY portal_code ON core.billing_emails TO kitstak_auth USING (
 session_user='kitstak_portal' AND org_id IS NULL AND template IN ('verify_email','reset_password')
 AND dedupe_key=current_setting('core.auth_mail_key',true)
 AND starts_with(dedupe_key,'code:'||template||':'));

-- A holder of the exact invitation UUID sees the same invite card as before tenant selection.
CREATE OR REPLACE FUNCTION core.portal_invite_lookup(target uuid)
RETURNS TABLE(id uuid,email text,role text,status text,"expiresAt" timestamp,"orgId" uuid,"orgName" text,"inviterName" text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT i.id,i.email,i.role,i.status,i.expires_at,o.id,o.name,u.name
    FROM core.invitation i JOIN core.organization o ON o.id=i.organization_id
    JOIN core."user" u ON u.id=i.inviter_id
    WHERE i.id=target AND session_user='kitstak_portal'
$$;
REVOKE ALL ON FUNCTION core.portal_invite_lookup(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.portal_invite_lookup(uuid) TO kitstak_auth;

-- The existing Better Auth accept hook verifies the invited mailbox, inviter grants and seats.
-- The caller has a session but does not yet have a membership. Only this actor's session and
-- identity are needed while accepting the invitation on its resolved organization handle.
GRANT SELECT,UPDATE ON core.session TO kitstak_portal;
DROP POLICY IF EXISTS portal_session ON core.session;
CREATE POLICY portal_session ON core.session TO kitstak_portal USING (
  user_id=nullif(current_setting('core.actor_id',true),'')::uuid);
ALTER POLICY runtime_limit ON core."user" USING (
 id IN (SELECT user_id FROM core.member WHERE organization_id=nullif(current_setting('core.org_id',true),'')::uuid)
 OR (session_user='kitstak_portal' AND id=nullif(current_setting('core.actor_id',true),'')::uuid));
DROP POLICY IF EXISTS portal_actor ON core."user";
CREATE POLICY portal_actor ON core."user" FOR SELECT TO kitstak_portal USING (
  id=nullif(current_setting('core.actor_id',true),'')::uuid);

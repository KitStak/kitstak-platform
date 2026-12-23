-- Only resolve a published public handle to its workspace. Re-read form under RLS.
CREATE OR REPLACE FUNCTION core.crm_form_org(token text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=1 THEN min(org_id::text)::uuid END FROM crm.views
    WHERE session_user='kitstak_crm' AND type='form' AND deleted_at IS NULL AND owner_id IS NULL
      AND token<>'' AND config->'form'->>'token'=token AND config->'form'->>'published'='true'
$$;
CREATE OR REPLACE FUNCTION core.pm_form_org(token text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=1 THEN min(org_id::text)::uuid END FROM pm.forms
    WHERE session_user='kitstak_projects' AND deleted_at IS NULL AND token<>'' AND public_token=token
$$;
REVOKE ALL ON FUNCTION core.crm_form_org(text), core.pm_form_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.crm_form_org(text), core.pm_form_org(text) TO kitstak_auth;

-- Resolve a native CRM token to the workspace needed to re-read it under RLS.
CREATE OR REPLACE FUNCTION core.crm_token_org(digest text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT t.org_id FROM crm.api_tokens t
    WHERE session_user='kitstak_crm' AND t.token_hash=digest AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at>now())
$$;
REVOKE ALL ON FUNCTION core.crm_token_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.crm_token_org(text) TO kitstak_auth;

-- Authenticate an exact digest before an organization is known. No table grant to the auth role.
CREATE OR REPLACE FUNCTION core.active_token(digest text)
RETURNS TABLE(id uuid,org_id uuid,user_id uuid,name text,scopes text[],expires_at timestamptz,last_used_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  RETURN QUERY SELECT t.id,t.org_id,t.user_id,t.name,t.scopes,t.expires_at,now()
    FROM core.api_tokens t
    WHERE t.token_hash=digest AND t.revoked_at IS NULL AND t.expires_at>now()
      AND EXISTS(SELECT FROM core.member m WHERE m.organization_id=t.org_id AND m.user_id=t.user_id
        AND m.role !~* '(^|,)[[:space:]]*deactivated:')
      AND NOT EXISTS(SELECT FROM core.sign_in_blocks b WHERE b.user_id=t.user_id);
  IF FOUND THEN
    UPDATE core.api_tokens t SET last_used_at=now()
      WHERE t.token_hash=digest AND (t.last_used_at IS NULL OR t.last_used_at<now()-interval '1 minute');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION core.audit_token(token uuid,workspace uuid,product text,operation text,
  dry boolean,success boolean,reason text,detail jsonb) RETURNS TABLE(id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  -- An owned refusal or dry run can be suppressed by the shared budget. Return a
  -- null ID in that case, but no row at all for an invalid caller.
  WITH owned AS (
    SELECT t.id,t.org_id FROM core.api_tokens t
    WHERE t.id=token AND t.org_id=workspace AND session_user='kitstak_'||product
  ), logged AS (
    INSERT INTO core.api_token_events AS a(token_id,org_id,app,action,dry_run,ok,error_code,target)
      SELECT t.id,t.org_id,product,operation,dry,success,reason,detail FROM owned t
      RETURNING a.id
  )
  SELECT l.id FROM owned LEFT JOIN logged l ON true WHERE NOT success OR dry OR l.id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION core.active_token(text),core.audit_token(uuid,uuid,text,text,boolean,boolean,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.active_token(text),core.audit_token(uuid,uuid,text,text,boolean,boolean,text,jsonb)
  TO kitstak_auth;

-- The Projects worker enumerates pending organization IDs, never event bodies.
CREATE OR REPLACE FUNCTION core.pending_signal_orgs(receiver text,cursor_id uuid,batch_size integer)
RETURNS TABLE(org_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT DISTINCT d.org_id FROM core.event_deliveries d JOIN core.event_outbox e
    ON (d.org_id,d.event_id)=(e.org_id,e.id)
    WHERE session_user='kitstak_projects' AND receiver='projects' AND d.consumer=receiver
      AND ((e.source='crm' AND e.kind IN ('crm_record.status_changed.v1','deal.won_wake.v1'))
        OR (e.source='wms' AND e.kind IN ('warehouse_record.status_changed.v1','inventory.received.v1'))
        OR (e.source='wms' AND e.kind='wms_feed.invalidated.v1' AND e.body#>>'{payload,table}' IN ('receipts','purchase_order_lines','purchase_orders','count_plans','count_plan_lines'))
        OR (e.source='projects' AND e.kind='task.created.v1'))
      AND d.processed_at IS NULL AND d.parked_at IS NULL AND d.available_at<=now()
      AND (cursor_id IS NULL OR d.org_id>cursor_id)
    ORDER BY d.org_id LIMIT greatest(0,least(batch_size,500))
$$;
REVOKE ALL ON FUNCTION core.pending_signal_orgs(text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.pending_signal_orgs(text,uuid,integer) TO kitstak_auth, kitstak_projects;
GRANT EXECUTE ON FUNCTION core.audit_token(uuid,uuid,text,text,boolean,boolean,text,jsonb) TO kitstak_scoped;

-- A new workspace and its first owner are inseparable. Never mutate an existing membership.
CREATE OR REPLACE FUNCTION core.crm_register_org(workspace uuid,actor uuid,label text,slug text,metadata text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF session_user<>'kitstak_crm' OR workspace IS NULL OR actor IS NULL
      OR workspace IS DISTINCT FROM nullif(current_setting('core.org_id',true),'')::uuid
      OR actor IS DISTINCT FROM nullif(current_setting('core.actor_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Onboarding scope mismatch' USING ERRCODE='42501';
  END IF;
  INSERT INTO core.organization(id,name,slug,metadata,created_at) VALUES($1,$3,$4,$5,now());
  INSERT INTO core.member(organization_id,user_id,role,created_at) VALUES($1,$2,'owner',now());
END $$;
CREATE OR REPLACE FUNCTION core.crm_slug_taken(slug text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM core.organization o WHERE o.slug=$1)
$$;
REVOKE ALL ON FUNCTION core.crm_register_org(uuid,uuid,text,text,text),core.crm_slug_taken(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.crm_register_org(uuid,uuid,text,text,text),core.crm_slug_taken(text) TO kitstak_crm;

-- Profile photos are user-owned. Never return the matching workspace or uploader.
CREATE OR REPLACE FUNCTION core.crm_asset_visible(id text,viewer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT session_user='kitstak_crm' AND $2=nullif(current_setting('core.actor_id',true),'')::uuid
    AND EXISTS(SELECT FROM crm.assets a WHERE a.id=$1 AND (
      (a.org_id IS NULL AND a.uploaded_by=$2)
      OR EXISTS(SELECT FROM core.member m WHERE m.user_id=$2 AND m.role !~* '(^|,)[[:space:]]*deactivated:'
        AND (m.organization_id=a.org_id OR (a.org_id IS NULL AND EXISTS(
          SELECT FROM core.member u WHERE u.organization_id=m.organization_id
            AND u.user_id=a.uploaded_by AND u.role !~* '(^|,)[[:space:]]*deactivated:'
        ))))
    ))
$$;
REVOKE ALL ON FUNCTION core.crm_asset_visible(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.crm_asset_visible(text,uuid) TO kitstak_crm, kitstak_auth;
GRANT USAGE ON SCHEMA crm TO kitstak_auth;
GRANT INSERT(id,org_id,uploaded_by) ON crm.assets TO kitstak_auth;
DROP POLICY IF EXISTS profile_upload ON crm.assets;
CREATE POLICY profile_upload ON crm.assets FOR INSERT TO kitstak_auth
  WITH CHECK(session_user='kitstak_crm' AND org_id IS NULL
    AND uploaded_by=nullif(current_setting('core.actor_id',true),'')::uuid);

-- Portal's first workspace. Serialize retries by account and recheck the live session.
-- The client cannot supply an organization ID, membership role or target user.
CREATE OR REPLACE FUNCTION core.portal_first_workspace(login_id uuid,label text,requested_slug text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := nullif(current_setting('core.actor_id',true),'')::uuid;
  workspace uuid;
BEGIN
  IF session_user<>'kitstak_portal' OR actor IS NULL THEN
    RAISE EXCEPTION 'Portal identity required' USING ERRCODE='42501';
  END IF;
  PERFORM FROM core."user" WHERE id=actor FOR UPDATE;
  PERFORM FROM core.session s WHERE s.id=login_id AND s.user_id=actor AND s.expires_at>now()
    AND NOT EXISTS (SELECT FROM core.sign_in_blocks b WHERE b.user_id=actor) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active session required' USING ERRCODE='42501';
  END IF;
  SELECT m.organization_id INTO workspace FROM core.member m
    WHERE m.user_id=actor AND m.role !~* '(^|,)[[:space:]]*deactivated:'
    ORDER BY m.created_at,m.id LIMIT 1;
  IF workspace IS NULL THEN
    INSERT INTO core.organization(name,slug,created_at) VALUES(label,requested_slug,now())
      RETURNING id INTO workspace;
    INSERT INTO core.member(organization_id,user_id,role,created_at) VALUES(workspace,actor,'owner',now());
  END IF;
  UPDATE core.session SET active_organization_id=workspace::text,active_team_id=NULL,updated_at=now()
    WHERE id=login_id AND user_id=actor;
  INSERT INTO core.user_last_org(user_id,org_id,updated_at) VALUES(actor,workspace,now())
    ON CONFLICT(user_id) DO UPDATE SET org_id=excluded.org_id,updated_at=now();
  RETURN workspace;
END $$;
REVOKE ALL ON FUNCTION core.portal_first_workspace(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.portal_first_workspace(uuid,text,text) TO kitstak_auth;

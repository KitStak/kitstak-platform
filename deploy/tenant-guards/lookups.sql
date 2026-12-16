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
  INSERT INTO core.api_token_events AS a(token_id,org_id,app,action,dry_run,ok,error_code,target)
    SELECT t.id,t.org_id,product,operation,dry,success,reason,detail FROM core.api_tokens t
    WHERE t.id=token AND t.org_id=workspace AND session_user='kitstak_'||product
    RETURNING a.id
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
        OR (e.source='wms' AND e.kind='warehouse_record.status_changed.v1')
        OR (e.source='projects' AND e.kind='task.created.v1'))
      AND d.processed_at IS NULL AND d.parked_at IS NULL AND d.available_at<=now()
      AND (cursor_id IS NULL OR d.org_id>cursor_id)
    ORDER BY d.org_id LIMIT greatest(0,least(batch_size,500))
$$;
REVOKE ALL ON FUNCTION core.pending_signal_orgs(text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.pending_signal_orgs(text,uuid,integer) TO kitstak_auth;
GRANT EXECUTE ON FUNCTION core.audit_token(uuid,uuid,text,text,boolean,boolean,text,jsonb) TO kitstak_scoped;

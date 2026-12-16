-- PR-4 now projects suspended users in the same transaction as everyone else.
-- Refuse to discard a pending reactivation from an older partial rollout.
DO $$
BEGIN
  IF EXISTS(SELECT FROM core.pending_role_bootstrap) THEN
    RAISE EXCEPTION 'Undo incomplete role backfills and replay PR-4 including suspended members';
  END IF;
END $$;
--> statement-breakpoint
DROP TRIGGER note_suspended_members ON core.role_cutover;
--> statement-breakpoint
DROP FUNCTION core.note_suspended_members();
--> statement-breakpoint
DROP TABLE core.pending_role_bootstrap;
--> statement-breakpoint
-- A guard can ask about activation only within its app and transaction tenant.
CREATE OR REPLACE FUNCTION core.role_enabled(tenant uuid,product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM core.role_cutover WHERE org_id=tenant AND app=product
    AND CASE current_setting('role',true)
      WHEN 'crew_app' THEN product='crew' AND tenant::text=current_setting('crew.org_id',true)
      WHEN 'pulse_app' THEN product='pulse' AND tenant::text=current_setting('pulse.org_id',true)
      WHEN 'ledger_app' THEN product='ledger' AND tenant::text=current_setting('ledger.org_id',true)
      ELSE true END)
$$;
--> statement-breakpoint
-- Guarded role editors cannot SELECT other applications' assignments.
CREATE FUNCTION core.role_editor_admin(org uuid,actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(
    SELECT FROM core.member_roles mr
    JOIN core.member m ON m.organization_id=mr.org_id AND m.user_id=mr.user_id
    JOIN core.role_cutover c ON c.org_id=mr.org_id AND c.app=mr.app
    WHERE mr.org_id=org AND mr.user_id=actor AND mr.app='core'
      AND mr.template IN ('core.owner','core.admin')
      AND lower(m.role) !~ '(^|,)[[:space:]]*deactivated:'
      AND NOT EXISTS(SELECT FROM jsonb_each(mr.scopes) d WHERE d.value <> '"all"'::jsonb)
      AND actor::text=current_setting('kitstak.role_actor',true)
      AND org::text=CASE current_setting('role',true)
          WHEN 'crew_app' THEN current_setting('crew.org_id',true)
          WHEN 'pulse_app' THEN current_setting('pulse.org_id',true)
          WHEN 'ledger_app' THEN current_setting('ledger.org_id',true)
          ELSE org::text END)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.role_editor_admin(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$
DECLARE guard text;
BEGIN
  FOREACH guard IN ARRAY ARRAY['crew_app','pulse_app','ledger_app'] LOOP
    IF EXISTS(SELECT FROM pg_roles WHERE rolname=guard) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION core.role_editor_admin(uuid,uuid), core.role_enabled(uuid,text) TO %I',guard);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- D11/D12. Backfilled assignments retain their permissions. New defaults cannot grant sensitive permissions.
CREATE OR REPLACE FUNCTION core.inherited_templates(product text, roles text[], fallback text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  WITH ranked AS (
    SELECT r FROM unnest(ARRAY['owner','admin','member','viewer','guest']) WITH ORDINALITY AS x(r,n)
      WHERE r=ANY(roles) ORDER BY n LIMIT 1
  ), selected AS (
    SELECT (SELECT r FROM ranked) AS best
  )
  SELECT CASE
    WHEN product IN ('core','crm') THEN ARRAY(
      SELECT DISTINCT r FROM unnest(roles) r
      WHERE r IN ('owner','admin','member','viewer','guest')
       OR (product='core' AND r IN ('billing','warehouse')))
    WHEN product='projects' THEN array_remove(ARRAY[best],NULL)
    WHEN best IN ('owner','admin') THEN ARRAY[best]
    WHEN product='ledger' AND best IS NOT NULL AND fallback='submitter' THEN ARRAY[fallback]
    WHEN product='crew' AND (best='member' OR 'warehouse'=ANY(roles))
      AND fallback IN ('lead','viewer') THEN ARRAY[fallback]
    WHEN product='pulse' AND best='member' AND fallback IN ('supervisor','viewer') THEN ARRAY[fallback]
    ELSE '{}'::text[] END FROM selected
$$;
--> statement-breakpoint
-- Trigger only. All object names are fixed and tenant and user come from the changed row.
CREATE OR REPLACE FUNCTION core.sync_member_templates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  product text;
  prior text[] := '{}';
  current_roles text[];
  prior_templates text[];
  current_templates text[];
  fallback text;
  explicit_role boolean;
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS (SELECT FROM core.role_cutover WHERE org_id=OLD.organization_id AND app='core')
        AND NOT EXISTS (SELECT FROM core.member WHERE organization_id=OLD.organization_id AND user_id=OLD.user_id) THEN
      DELETE FROM core.billing_managers WHERE org_id=OLD.organization_id AND user_id=OLD.user_id;
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.organization_id,NEW.user_id) IS DISTINCT FROM (OLD.organization_id,OLD.user_id) THEN
      RAISE EXCEPTION 'Replace memberships by removing the old membership first';
    END IF;
    prior := regexp_split_to_array(regexp_replace(btrim(OLD.role),'^deactivated:','','i'),'\s*,\s*');
  END IF;
  current_roles := regexp_split_to_array(regexp_replace(btrim(NEW.role),'^deactivated:','','i'),'\s*,\s*');
  FOR product IN SELECT app FROM core.role_cutover WHERE org_id=NEW.organization_id AND app <> 'wms'
  LOOP
    fallback := NULL;
    IF product IN ('crew','ledger','pulse') THEN
      -- Explicit app assignments outrank membership defaults. A custom role
      -- is independent, never deleted or rewritten by these transitions.
      EXECUTE format('SELECT EXISTS (SELECT FROM %I.member_roles WHERE org_id=$1 AND user_id=$2),
        (SELECT default_member_role FROM %I.settings WHERE org_id=$1)',product,product)
        INTO explicit_role, fallback USING NEW.organization_id,NEW.user_id;
      IF explicit_role THEN CONTINUE; END IF;
    END IF;
    prior_templates := core.inherited_templates(product, prior, fallback);
    current_templates := core.inherited_templates(product, current_roles, fallback);
    IF product='core' AND EXISTS (
      SELECT FROM core.billing_managers WHERE org_id=NEW.organization_id AND user_id=NEW.user_id
    ) THEN
      prior_templates := array_append(prior_templates,'billing');
      current_templates := array_append(current_templates,'billing');
    END IF;
    DELETE FROM core.member_roles mr
      WHERE mr.org_id=NEW.organization_id AND mr.user_id=NEW.user_id AND mr.app=product
        AND mr.template IS NOT NULL AND mr.granted_by IS NULL
        AND split_part(mr.template,'.',2)=ANY(prior_templates)
        AND NOT split_part(mr.template,'.',2)=ANY(current_templates);
    INSERT INTO core.member_roles(org_id,user_id,app,template,scopes)
      SELECT NEW.organization_id, NEW.user_id, product, product||'.'||r,
        CASE product WHEN 'projects' THEN '{"project":"all"}'::jsonb WHEN 'crew' THEN '{"site":"all"}'::jsonb ELSE '{}'::jsonb END
      FROM unnest(current_templates) r WHERE NOT r=ANY(prior_templates)
      ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NULL;
END $$;

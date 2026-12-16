-- PR-4 sets this marker inside its serializable transaction, only after parity checks.
-- Installing the migration alone must leave legacy installations unchanged.
CREATE TABLE core.role_cutover (
  org_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('core','crm','projects','wms','ledger','crew','pulse')),
  PRIMARY KEY (org_id, app)
);
--> statement-breakpoint
ALTER TABLE core.role_cutover ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A suspended member keeps assignments but cannot use them. Compute deltas using
-- the saved pre-suspension role so reactivation does not restore removed grants.
CREATE FUNCTION core.inherited_templates(product text, roles text[], fallback text)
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
      AND fallback IN ('lead','supervisor','viewer') THEN ARRAY[fallback]
    WHEN product='pulse' AND best='member' AND fallback IN ('manager','supervisor','viewer') THEN ARRAY[fallback]
    ELSE '{}'::text[] END FROM selected
$$;
--> statement-breakpoint
-- Trigger only. All object names are fixed and tenant and user come from the changed row.
CREATE FUNCTION core.sync_member_templates() RETURNS trigger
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.sync_member_templates() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sync_member_templates AFTER INSERT OR DELETE OR UPDATE OF role,organization_id,user_id ON core.member
FOR EACH ROW EXECUTE FUNCTION core.sync_member_templates();
--> statement-breakpoint
CREATE FUNCTION core.sync_billing_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid := coalesce(NEW.org_id,OLD.org_id);
  person uuid := coalesce(NEW.user_id,OLD.user_id);
  membership text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (OLD.org_id,OLD.user_id) IS DISTINCT FROM (NEW.org_id,NEW.user_id) THEN
      RAISE EXCEPTION 'Replace the billing manager instead of moving it';
    END IF;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM core.role_cutover WHERE org_id=tenant AND app='core') THEN RETURN NULL; END IF;
  SELECT role INTO membership FROM core.member WHERE organization_id=tenant AND user_id=person FOR UPDATE;
  IF TG_OP='DELETE' THEN
    IF membership IS NULL OR NOT 'billing'=ANY(regexp_split_to_array(regexp_replace(btrim(membership),'^deactivated:','','i'),'\s*,\s*')) THEN
      DELETE FROM core.member_roles WHERE org_id=tenant AND user_id=person AND template='core.billing';
    END IF;
  ELSE
    IF membership IS NULL OR lower(membership) ~ '(^|,)[[:space:]]*deactivated:' THEN
      RAISE EXCEPTION 'An active member is required';
    END IF;
    INSERT INTO core.member_roles(org_id,user_id,app,template)
      VALUES (tenant,person,'core','core.billing') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.sync_billing_template() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sync_billing_template AFTER INSERT OR DELETE OR UPDATE OF org_id,user_id ON core.billing_managers
FOR EACH ROW EXECUTE FUNCTION core.sync_billing_template();

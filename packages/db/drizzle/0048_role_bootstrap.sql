-- Explicit platform activation for future tenants. Empty on installation.
-- PR-4 supplies the per-organization markers for existing tenants.
CREATE TABLE core.role_bootstrap (
 app text PRIMARY KEY CHECK(app IN ('core','crm','projects','wms','pulse','ledger','crew'))
);
--> statement-breakpoint
ALTER TABLE core.role_bootstrap ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE FUNCTION core.bootstrap_new_roles() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO core.role_cutover(org_id,app) SELECT NEW.id,app FROM core.role_bootstrap;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.bootstrap_new_roles() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bootstrap_new_roles AFTER INSERT ON core.organization
FOR EACH ROW EXECUTE FUNCTION core.bootstrap_new_roles();
--> statement-breakpoint
-- Only people suspended at cutover were omitted from PR-4. Track them explicitly:
-- an empty set of current grants can also mean a deliberate revocation.
CREATE TABLE core.pending_role_bootstrap (
 org_id uuid NOT NULL, app text NOT NULL, member_id uuid NOT NULL REFERENCES core.member(id) ON DELETE CASCADE,
 PRIMARY KEY(org_id,app,member_id),
 FOREIGN KEY(org_id,app) REFERENCES core.role_cutover(org_id,app) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE core.pending_role_bootstrap ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE FUNCTION core.note_suspended_members() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO core.pending_role_bootstrap(org_id,app,member_id)
    SELECT NEW.org_id,NEW.app,m.id FROM core.member m WHERE m.organization_id=NEW.org_id
      AND lower(btrim(m.role)) LIKE 'deactivated:%';
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.note_suspended_members() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER note_suspended_members AFTER INSERT ON core.role_cutover
FOR EACH ROW EXECUTE FUNCTION core.note_suspended_members();
--> statement-breakpoint
INSERT INTO core.pending_role_bootstrap(org_id,app,member_id)
  SELECT c.org_id,c.app,m.id FROM core.role_cutover c JOIN core.member m ON m.organization_id=c.org_id
   WHERE lower(btrim(m.role)) LIKE 'deactivated:%';
--> statement-breakpoint
-- Guarded readers need only this boolean, never a write grant or direct table access.
CREATE FUNCTION core.role_enabled(tenant uuid,product text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM core.role_cutover WHERE org_id=tenant AND app=product)
$$;
--> statement-breakpoint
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
    IF TG_OP='UPDATE' AND lower(btrim(NEW.role)) NOT LIKE 'deactivated:%' THEN
      DELETE FROM core.pending_role_bootstrap WHERE org_id=NEW.organization_id AND app=product AND member_id=NEW.id;
      IF FOUND THEN prior_templates:='{}'; END IF;
    END IF;
    current_templates := core.inherited_templates(product, current_roles, fallback);
    IF product='core' AND EXISTS (
      SELECT FROM core.billing_managers WHERE org_id=NEW.organization_id AND user_id=NEW.user_id
    ) THEN
      prior_templates := array_append(prior_templates,'billing');
      IF TG_OP='UPDATE' AND lower(btrim(NEW.role)) NOT LIKE 'deactivated:%' THEN
      DELETE FROM core.pending_role_bootstrap WHERE org_id=NEW.organization_id AND app=product AND member_id=NEW.id;
      IF FOUND THEN prior_templates:='{}'; END IF;
    END IF;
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

-- Independent of the lifetime of the organization, member and subject. No FK cascades.
-- Allow only known event codes, UUIDs and field names, never request payloads or values.
CREATE TABLE core.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  org_id uuid NOT NULL,
  actor_id uuid,
  source text NOT NULL CHECK (source IN ('core','portal','crm','wms','projects','pulse','crew','ledger')),
  action text NOT NULL CHECK (action IN (
    'organization.insert','organization.update','organization.delete',
    'member.insert','member.update','member.delete',
    'roles.insert','roles.update','roles.delete',
    'role_permissions.insert','role_permissions.update','role_permissions.delete',
    'member_roles.insert','member_roles.update','member_roles.delete',
    'auth.sign_in','auth.sign_in_failed','auth.organization_switched','auth.forbidden',
    'api_token.created','api_token.authenticated','api_token.revoked','api_token.used','api_token.denied','api_token.failed',
    'activity.created','activity.updated','activity.deleted','activity.recorded','activity.archived',
    'activity.restored','activity.approved','activity.rejected','activity.sent','activity.linked',
    'activity.unlinked','billing.recorded','security.recorded'
  )),
  entity_type text NOT NULL CHECK (entity_type IN (
    'organization','member','roles','role_permissions','member_roles','user','api_token',
    'activity','billing','security','customer','project','invoice','task','order','employee',
    'job','account','item','vendor','product','contact','warehouse'
  )),
  entity_id uuid NOT NULL,
  changes text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(changes)<=16 AND changes <@ ARRAY[
      'name','slug','logo','metadata','role','user_id','organization_id','app','label','based_on',
      'template','role_id','scopes','permission','effect','granted_by','created_by'
    ]::text[]
  )
);
--> statement-breakpoint
ALTER TABLE core.audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON core.audit_events FROM PUBLIC;
--> statement-breakpoint
CREATE INDEX audit_org_time ON core.audit_events(org_id,occurred_at DESC,id DESC);
--> statement-breakpoint
CREATE INDEX audit_source_time ON core.audit_events(org_id,source,occurred_at DESC,id DESC);
--> statement-breakpoint
CREATE FUNCTION core.reject_audit_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Audit history is append-only' USING ERRCODE='42501';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.reject_audit_mutation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON core.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION core.reject_audit_mutation();
--> statement-breakpoint
-- Capture writes in the originating transaction. Existing role_change_log retains
-- the registry permission ID (including H grants) and scope-specific identifiers.
CREATE FUNCTION core.audit_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid := nullif(current_setting('core.actor_id',true),'')::uuid;
  tenant uuid;
  subject uuid;
  rec record;
  fields text[];
  changed text[];
BEGIN
  IF TG_OP='DELETE' THEN rec:=OLD; ELSE rec:=NEW; END IF;
  IF TG_TABLE_NAME='organization' THEN
    tenant:=rec.id; subject:=rec.id;
    fields:=ARRAY['name','slug','logo','metadata'];
  ELSIF TG_TABLE_NAME='member' THEN
    tenant:=rec.organization_id; subject:=rec.id;
    fields:=ARRAY['role','user_id','organization_id'];
  ELSE
    actor:=coalesce(nullif(current_setting('kitstak.role_actor',true),'')::uuid,actor);
    IF TG_TABLE_NAME='role_permissions' THEN
      subject:=rec.role_id;
      SELECT org_id INTO tenant FROM core.roles WHERE id=subject;
      -- A cascade after deleting the parent is represented by roles.delete.
      IF NOT FOUND THEN RETURN NULL; END IF;
      fields:=ARRAY['permission','effect','role_id'];
    ELSIF TG_TABLE_NAME='roles' THEN
      tenant:=rec.org_id; subject:=rec.id;
      fields:=ARRAY['app','label','based_on','created_by'];
    ELSE
      tenant:=rec.org_id; subject:=rec.id;
      fields:=ARRAY['app','user_id','template','role_id','scopes','granted_by'];
    END IF;
  END IF;
  SELECT ARRAY(SELECT k FROM unnest(fields) AS k
    WHERE to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k) INTO changed;
  IF TG_OP='UPDATE' AND cardinality(changed)=0 THEN RETURN NULL; END IF;
  INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id,changes)
    VALUES(tenant,actor,'core',TG_TABLE_NAME||'.'||lower(TG_OP),TG_TABLE_NAME,subject,changed);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_membership() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_membership AFTER INSERT OR UPDATE OR DELETE ON core.organization
  FOR EACH ROW EXECUTE FUNCTION core.audit_membership();
--> statement-breakpoint
CREATE TRIGGER audit_membership AFTER INSERT OR UPDATE OF role,user_id,organization_id OR DELETE ON core.member
  FOR EACH ROW EXECUTE FUNCTION core.audit_membership();
--> statement-breakpoint
CREATE TRIGGER audit_membership AFTER INSERT OR UPDATE OR DELETE ON core.roles
  FOR EACH ROW EXECUTE FUNCTION core.audit_membership();
--> statement-breakpoint
CREATE TRIGGER audit_membership AFTER INSERT OR UPDATE OR DELETE ON core.member_roles
  FOR EACH ROW EXECUTE FUNCTION core.audit_membership();
--> statement-breakpoint
CREATE TRIGGER audit_membership AFTER INSERT OR UPDATE OR DELETE ON core.role_permissions
  FOR EACH ROW EXECUTE FUNCTION core.audit_membership();
